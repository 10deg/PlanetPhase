#pragma once
#include "projection.hpp"
#include "sources.hpp"
#include <cctype>
#include <sstream>
#include <set>

namespace planet {
struct Reply {
    Bytes data;
    Str mime;
    int status = 200;
};
inline Reply response(Str s, Str mime = "application/json", int status = 200) {
    return {Bytes(s.begin(), s.end()), mime, status};
}
inline Reply failure(Str why, int code = 400) {
    return response(JSON{{"error", why}}.dump(), "application/json", code);
}
inline Str stringOf(const Bytes& data) {
    return Str(data.begin(), data.end());
}
// Keep the same export contract as the Tauri bridge on both platforms.
inline size_t exportLimit(bool png) {
    return (png ? 64 : 12) * 1024 * 1024;
}
inline Str exportName(bool png, const Str& query, const Bytes& buf) {
    need(buf.size() <= exportLimit(png), "文件过大");
    if (png) {
        need(buf.size() >= 8 && !memcmp(buf.data(), "\211PNG\r\n\032\n", 8), "无法保存无效或过大的 PNG");
        if (query.size() >= 4 && query.size() <= 80 && query.substr(query.size() - 4) == ".png" &&
            query.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-") ==
                Str::npos)
            return query;
        return "planet-map.png";
    }
    auto o = JSON::parse(buf, nullptr, false);
    need(o.is_object() && o.contains("version") && o["version"] == 4 && o["tags"].is_array() &&
             o["features"].is_array(),
         "无法保存无效或过大的标签文件");
    const char* bodies[] = {"Moon", "Mercury", "Venus", "Mars"};
    for (int i = 0; i < 4; i++)
        if (o["body"] == bodies[i])
            return Str(codes[i]) + "-feature-tags.json";
    throw std::runtime_error("无效的天体");
}
inline Str percentDecode(const Str& text) {
    Str out;
    for (size_t i = 0; i < text.size(); i++) {
        char c = text[i];
        if (c == '%' && i + 2 < text.size()) {
            auto hex = [](char v) {
                if (v >= '0' && v <= '9')
                    return v - '0';
                v = std::tolower((unsigned char)v);
                need(v >= 'a' && v <= 'f', "URL");
                return v - 'a' + 10;
            };
            out += char(hex(text[i + 1]) * 16 + hex(text[i + 2]));
            i += 2;
        } else
            out += c == '+' ? ' ' : c;
    }
    return out;
}
struct Args {
    std::map<Str, Str> q;
    explicit Args(const Str& s) {
        std::istringstream stream(s);
        Str field;
        while (std::getline(stream, field, '&')) {
            auto k = field.find('=');
            if (k != Str::npos)
                q[percentDecode(field.substr(0, k))] = percentDecode(field.substr(k + 1));
        }
    }
    Str get(const Str& key, Str fallback = "") const {
        auto p = q.find(key);
        return p == q.end() ? fallback : p->second;
    }
    double number(Str key, double fallback, double lo, double hi) const {
        auto v = get(key);
        if (v.empty())
            return fallback;
        size_t n = 0;
        double a = std::stod(v, &n);
        need(n == v.size() && a >= lo && a <= hi, "数值超出范围");
        return a;
    }
    Site site() const {
        Site s;
        s.lon = number("lon", 116.4, -180, 180);
        s.lat = number("lat", 39.9, -90, 90);
        s.height = number("height", 0, -12000, 100000);
        s.zone = number("tz", 8, -14, 14);
        Str date = get("when");
        if (!date.empty()) {
            if (date.size() > 10 && date[10] == ' ')
                date[10] = 'T';
            Date d{};
            size_t end = 16;
            int n =
                sscanf(date.c_str(), "%4d-%2d-%2dT%2d:%2d", &d.year, &d.month, &d.day, &d.hour, &d.minute);
            need(date.size() >= end && n == 5 && d.year >= 1800 && d.year <= 2200 && date[4] == '-' &&
                     date[7] == '-' && date[10] == 'T' && date[13] == ':',
                 "无效的观测日期时间");
            if (date[end] == ':') {
                need(date.size() >= end + 3 && isdigit((unsigned char)date[end + 1]) &&
                         isdigit((unsigned char)date[end + 2]),
                     "无效的秒数");
                d.second = (date[end + 1] - '0') * 10 + date[end + 2] - '0';
                end += 3;
            }
            if (date[end] == '.') {
                end++;
                while (end < date.size() && isdigit((unsigned char)date[end]))
                    end++;
            }
            auto zone = date.substr(end);
            int offset = s.offset();
            if (zone == "Z")
                offset = 0;
            else if (!zone.empty()) {
                int hour = 0, minute = 0;
                need(zone.size() == 6 && (zone[0] == '+' || zone[0] == '-') &&
                         sscanf(zone.c_str() + 1, "%2d:%2d", &hour, &minute) == 2 && hour >= 0 && hour < 24 &&
                         minute >= 0 && minute < 60,
                     "无效的时区");
                offset = (hour * 3600 + minute * 60) * (zone[0] == '-' ? -1 : 1);
            }
            s.utc = d.seconds() - offset;
        }
        return s;
    }
};
inline JSON iso(int64_t seconds) {
    if (!seconds)
        return nullptr;
    auto d = Date::from(seconds);
    return d.date() + "T" + d.time() + "+00:00";
}
inline JSON xyz(Vec v) {
    return {v.x, v.y, v.z};
}
inline JSON lonLat(Vec v) {
    auto g = geographic(v);
    return {g.lon, g.lat};
}
inline JSON basis(Vec up, Vec north) {
    return {{"up", xyz(up)}, {"east", xyz(north.cross(up))}, {"north", xyz(north)}};
}

// Re-encode lossless PH01 grids as unfiltered RGB PNG for the original canvas decoder.
// Stored DEFLATE blocks avoid a second compression pass on local, in-process transfers.
inline Bytes pngGrid(const Image& grid) {
    Bytes out{137, 80, 78, 71, 13, 10, 26, 10};
    auto word = [](Bytes& b, uint32_t v) {
        for (int n = 24; n >= 0; n -= 8)
            b.push_back(uint8_t(v >> n));
    };
    auto chunk = [&](const char* type, const Bytes& b) {
        word(out, uint32_t(b.size()));
        auto begin = out.size();
        out.insert(out.end(), type, type + 4);
        out.insert(out.end(), b.begin(), b.end());
        word(out, crc32(0, out.data() + begin, unsigned(b.size() + 4)));
    };
    Bytes header;
    word(header, grid.w);
    word(header, grid.h);
    header.insert(header.end(), {8, 2, 0, 0, 0});
    chunk("IHDR", header);
    Bytes stream{0x78, 0x01};
    uLong check = 1;
    unsigned len = 3 * grid.w + 1;
    stream.reserve((len + 5) * grid.h + 6);
    for (int y = 0; y < grid.h; y++) {
        stream.insert(stream.end(),
                      {u8(y == grid.h - 1), u8(len), u8(len >> 8), u8(~len), u8((~len) >> 8), 0});
        const u8* row = grid.at(0, y);
        for (int x = 0; x < grid.w; x++, row += 4) {
            stream.push_back(row[2]);
            stream.push_back(row[1]);
            stream.push_back(row[0]);
        }
        check = adler32(check, stream.data() + stream.size() - len, len);
    }
    word(stream, uint32_t(check));
    chunk("IDAT", stream);
    chunk("IEND", {});
    return out;
}
struct LunarFiles {
    std::unique_ptr<Atlas> atlas;
    Bytes dem, features, ranks;
    fs::path tiles;
    ~LunarFiles() {
        if (!tiles.empty()) {
            std::error_code ec;
            fs::remove(tiles, ec);
        }
    }
    LunarFiles(const fs::path& root, bool folder) {
        auto manifest = JSON::parse(bundled("MapData/moon-addon.json"));
        auto read = [&](Str name) {
            auto path = "MoonData/" + name;
            Bytes data = folder ? load(root / path) : readzip(root / moonPackage, path.c_str());
            const auto& m = manifest.at(name);
            need(m.at("bytes") == data.size() && m.at("sha256") == sha256(data), "月面补充包校验失败");
            return data;
        };
        atlas = std::make_unique<Atlas>(read("SLDEM-500m-Q80.lmap"));
        dem = read("moon_dem_high.png");
        features = read("moon_features.json");
        ranks = read("moon_prominence.json");
        tiles = temporaryDB(read("moon_tiles.sqlite"));
    }
};
struct Service : Sources {
    std::unique_ptr<LunarFiles> moon;
    std::map<Str, Bytes> catalogues;
    explicit Service(fs::path p = {}) : Sources(std::move(p)) {
        bool invalid = false;
        for (const auto& root : {dataDirectory(), fs::current_path()}) {
            for (bool folder : {false, true}) {
                try {
                    if (folder ? !fs::is_directory(root / "MoonData") : !fs::is_regular_file(root / moonPackage))
                        continue;
                    moon = std::make_unique<LunarFiles>(root, folder);
                    return;
                } catch (const std::exception&) {
                    invalid = true;
                }
            }
        }
        if (invalid)
            warning += "月面补充包校验失败，已保留月相总览。";
    }
    const JSON& metadata(int k) const { return meta.at(!k && moon ? "detailed" : codes[k]); }
    int level(int k) const {
        return hd.has(k) ? hdZoom[k] : metadata(k).at("health").at("cache").at("max_zoom").get<int>();
    }
    JSON health(int k) const {
        Str key = codes[k];
        JSON h = metadata(k).at("health");
        h["ephemeris_kernel"] = kernel();
        h["offline_pack"] = hd.name;
        if (!warning.empty())
            h["offline_error"] = warning;
        if (hd.has(k)) {
            h["cache"] = hd.tiles.at(key);
            for (auto& it : h["textures"].items()) {
                auto name = key + "_" + it.key();
                if (hd.tiles.contains(name))
                    it.value()["cache"] = hd.tiles.at(name);
            }
        }
        bool custom = entries.contains(key);
        if (custom || hd.has(k)) {
            Str id = custom ? entries.at(key).at("asset").get<Str>() : hd.folder.filename().u8string();
            if (custom) {
                const auto& e = entries.at(key);
                h["dem"] = {{"name", e.at("name")},
                            {"label", e.at("name")},
                            {"resolution_m", e.at("resolution_m")},
                            {"custom", true}};
                h["dem_fallback"] = nullptr;
            }
            h["dem_texture"] = id;
            for (auto res : {"high", "low"}) {
                int w = res[0] == 'h' ? 4096 : 1024;
                h["dem_variants"][res] = {{"width", w},
                                          {"resolution_m", round(2 * PI * radii[k] * 10000 / w) / 10},
                                          {"version", id},
                                          {"filled_version", !custom && k == 2 ? JSON(id) : JSON(nullptr)}};
            }
        }
        return h;
    }
    JSON observation(int k, const Site& s, const Clock& c, const Args& args, bool sky) {
        Phase p = astro.observe(k, c);
        Vec right = p.zenith.cross(p.up);
        auto bearing = [&](Vec axis) { return atan2(axis.dot(right), axis.dot(p.zenith)) / DEG; };
        JSON r = {{"when_utc", iso(s.utc)},
                  {"distance_km", p.distance},
                  {"angular_diameter_arcsec", p.diameter},
                  {"altitude_deg", p.altitude},
                  {"azimuth_deg", p.azimuth},
                  {"illuminated", p.fraction},
                  {"sun", xyz(p.sun)},
                  {"basis", basis(p.up, p.celestial)},
                  {"horizon_basis", basis(p.up, p.zenith)},
                  {"north_angles_deg", {{"celestial", bearing(p.celestial)}, {"pole", bearing(p.north)}}}};
        if (k == 5)
            r["ring"] = {{"pole", {right.z, p.zenith.z, p.up.z}},
                         {"opening_deg", sineAngle(p.up.z)},
                         {"solar_opening_deg", sineAngle(p.sun.z)}};
        if (k >= 4) {
            r.erase("when_utc");
            r.erase("basis");
            if (k != 4) {
                r.erase("horizon_basis");
                r.erase("sun");
            }
            if (k == 8) {
                r.erase("illuminated");
                r.erase("north_angles_deg");
            }
            return r;
        }
        r.update(
            JSON{{"max_tile_zoom", level(k)}, {"magnitude", p.magnitude}, {"elongation_deg", p.elongation}});
        if (sky) {
            r.erase("when_utc");
            return r;
        }
        auto g = astro.geocentric(k, c);
        r["geocentric"] = {{"distance_km", g.distance},
                           {"angular_diameter_arcsec", g.diameter},
                           {"distance_au", g.distance / 149597870.7},
                           {"phase_angle_deg", angle(g.up, g.sun)},
                           {"illuminated", g.fraction},
                           {"subobserver", lonLat(g.up)}};
        r.update(JSON{{"ephemeris", kernel().at("name")},
                      {"distance_au", p.distance / 149597870.7},
                      {"heliocentric_au", p.solarDistance / 149597870.7},
                      {"orbital_speed_km_s", p.speed},
                      {"light_time_s", p.distance / C},
                      {"phase_angle_deg", angle(p.up, p.sun)},
                      {"ra_deg", p.ra},
                      {"dec_deg", p.dec},
                      {"subobserver", lonLat(p.up)},
                      {"subsolar", lonLat(p.sun)}});
        if (!k && args.get("preview") != "1") {
            double diff, age = astro.moonAge(c, &diff);
            r["lunar"] = {{"phase_name", phaseName(age, g.fraction, diff)},
                          {"elongation_ecliptic_deg", diff},
                          {"age_days", age >= 0 ? JSON(age) : JSON(nullptr)}};
        }
        if (args.get("events") == "1") {
            Str limb = args.get("limb", "upper_limb"), transit = args.get("transit", "meridian"),
                refraction = args.get("refraction", "1");
            need((limb == "upper_limb" || limb == "center") &&
                     (transit == "highest" || transit == "meridian") &&
                     (refraction == "0" || refraction == "1"),
                 "无效的升落或中天判据");
            int64_t midnight = s.utc - (s.utc % 86400 + 86400) % 86400;
            if (midnight - 2 * 86400 < astro.eph.startUTC || midnight + 3 * 86400 >= astro.eph.endUTC)
                r["events_error"] = "星历覆盖不足，无法计算完整升落周期";
            else {
                auto e = astro.passage(k, s, limb != "center", refraction != "0", transit == "highest");
                r["events"] = {{"rise_utc", iso(e.rise)},
                               {"transit_utc", iso(e.transit)},
                               {"set_utc", iso(e.set)},
                               {"next_rise_utc", iso(e.next)},
                               {"transit_elevation_deg", e.transit ? JSON(e.high) : JSON(nullptr)}};
            }
        }
        return r;
    }
    Reply ephemeris(int k, const Args& args) {
        Site s = args.site();
        if (s.utc < astro.eph.startUTC || s.utc >= astro.eph.endUTC) {
            auto h = kernel();
            return failure("当前星历的可用日期约为 " + h.at("start").get<Str>() + " 至 " +
                           h.at("end").get<Str>() + "（UTC）");
        }
        auto c = astro.at(s, s.utc);
        if (k >= 0)
            return response(observation(k, s, c, args, false).dump());
        JSON sky = {{"when_utc", iso(s.utc)}, {"fallback", JSON::array()}};
        for (int i = 0; i < 9; i++) {
            if (i >= 4 && i < 8 && !astro.eph.covers(bodyIds[i], c.t))
                sky["fallback"].push_back(codes[i]);
            sky["bodies"][codes[i]] = observation(i, s, c, args, true);
            if (i >= 5 && i <= 7)
                sky["textures"][codes[i]] = "/static/" + Str(codes[i]) + "-schematic.png";
        }
        return response(sky.dump());
    }
    Reply features(int k, bool preview) {
        Str key = codes[k], id = key + (preview ? "-preview" : "");
        auto& buf = catalogues[id];
        if (!buf.empty())
            return {buf, "application/json"};
        auto obj = JSON::parse(!k && moon ? moon->features : bundled("MapData/" + key + "_features.json"));
        auto landmarks = JSON::parse(bundled("MapData/landmarks.json")).at(key);
        auto scores = !k && moon ? JSON::parse(moon->ranks)
                      : k        ? JSON::parse(bundled("MapData/prominence.json")).at(key)
                                 : JSON::object();
        std::set<Str> enabled;
        JSON classes = metadata(k).at("classes"), summary = JSON::object();
        for (auto& item : classes) {
            Str cls = item.at("id");
            summary[cls] = item["label"];
            if (item.value("default", true))
                enabled.insert(cls);
        }
        JSON rows = JSON::array(), rest = JSON::array();
        auto& data = obj.at("features");
        auto diameter = [](const JSON& v) { return std::max(0., v.value("diameter_km", 0.)); };
        std::stable_sort(data.begin(), data.end(),
                         [&](const JSON& a, const JSON& b) { return diameter(a) > diameter(b); });
        // Match the decimal precision and tie handling of the shared catalogue.
        auto decimal = [](double x, int digits) { return std::stod(fmt("%.*f", digits, x)); };
        for (auto& v : data) {
            Str fid = v.at("id"), cls = v.at("class");
            bool landmark = landmarks.contains(fid) && landmarks[fid] == v.at("name_en");
            if (preview && !landmark && !enabled.count(cls))
                continue;
            for (auto field : {"name_zh", "name_en"})
                if (!v.contains(field))
                    v[field] = "";
            if (v["name_en"] == "")
                v["name_en"] = v["name_zh"];
            auto longitude = [](double x) { return turn(x + 180.) - 180.; };
            v["lon"] = decimal(longitude(v.at("lon")), preview ? 5 : 6);
            v["lat"] = decimal(v.at("lat"), preview ? 5 : 6);
            v["diameter_km"] = decimal(diameter(v), preview ? 2 : 3);
            if (v.contains("label_center")) {
                auto& center = v["label_center"];
                center["lon"] = longitude(center.at("lon"));
            }
            if (preview) {
                JSON entry;
                for (auto field :
                     {"id", "name_en", "name_zh", "class", "lat", "lon", "diameter_km", "label_center"})
                    if (v.contains(field))
                        entry[field] = v[field];
                if (landmark)
                    rows.push_back(std::move(entry));
                else if (rest.size() < 1800)
                    rest.push_back(std::move(entry));
                continue;
            }
            if (landmark)
                v["priority"] = "landmark";
            if (scores.contains(fid)) {
                const auto& rank = scores[fid];
                if (rank.size() == 4 && fabs(rank[0].get<double>() - v.at("lon").get<double>()) < .0001 &&
                    fabs(rank[1].get<double>() - v.at("lat").get<double>()) < .0001) {
                    v["contrast"] = rank[2];
                    v["relief"] = rank[3];
                }
            }
            if (!v.contains("aliases"))
                v["aliases"] = JSON::array();
            v["layer"] = cls;
            v["name"] = v["name_zh"] == "" ? v["name_en"] : v["name_zh"];
            for (auto field : {"outline", "elevation_m"})
                if (!v.contains(field))
                    v[field] = nullptr;
            for (auto field : {"outline_source", "note"})
                if (!v.contains(field))
                    v[field] = "";
            if (!v.contains("kind") || v["kind"] == "")
                v["kind"] = cls;
            rows.push_back(std::move(v));
        }
        for (auto& v : rest)
            if (rows.size() < 1800)
                rows.push_back(std::move(v));
        if (preview)
            obj = {{"classes", summary}};
        else {
            obj.erase("sources");
            obj["mtime"] = metadata(k).at("mtime");
            obj["classes"] = classes;
            obj["total"] = rows.size();
            obj["source"] = key + "_features.json";
            obj["errors"] = JSON::array();
        }
        obj["features"] = std::move(rows);
        auto text = obj.dump();
        buf.assign(text.begin(), text.end());
        return {buf, "application/json"};
    }

    const Image& grid(int k, const Args& args, bool point = false) {
        Str key = codes[k];
        bool custom = entries.contains(key);
        bool defaults = point || !args.q.count("resolution");
        Str res = defaults ? (custom || hd.has(k) || (!k && moon) || k >= 2 ? "high" : "low")
                           : args.get("resolution");
        Str fill = args.get("fill", "0");
        need((res == "high" || res == "low") && (fill == "1" || fill == "0"), "高程分辨率或补缺选项错误");
        bool filled = k == 2 && !custom && (defaults || fill == "1");
        Str name = key + "_dem_" + res + (filled ? "_filled" : "");
        auto it = grids.find(name);
        if (it != grids.end())
            return it->second;
        Image data;
        if (custom)
            data = decodeImage(load(folder(entries.at(key)) / (res + ".png")), true);
        else if (hd.has(k))
            data = decodeImage(load(hd.cache(name + ".png")), true);
        else if (!k && res == "high" && moon)
            data = decodeImage(moon->dem, true);
        else
            data = unpackDEM("MapData/" + name + ".phz");
        if (grids.size() >= 4)
            grids.clear();
        return grids.emplace(name, std::move(data)).first->second;
    }
    Reply heights(int k, const Args& args, bool point) {
        need(args.q.count("lon") && args.q.count("lat"), "请指定测量点经纬度");
        if (!point)
            need(args.get("kind") == "circle" ? args.q.count("radius")
                                              : args.q.count("lon2") && args.q.count("lat2"),
                 "缺少测量参数");
        auto& img = grid(k, args, point);
        double radius = radii[k], pitch = 2 * PI * 1000 * radius / img.w;
        Geo a{args.number("lon", 0, -180, 180), args.number("lat", 0, -90, 90)};
        bool estimated = false;
        auto sample = [&](Geo g, int dx = 0, int dy = 0) {
            int x = (int((wrap(g.lon) + 180) * img.w / 360) + img.w + dx) % img.w;
            int y = std::clamp(int((90 - g.lat) * img.h / 180), 0, img.h - 1) + dy;
            if (y < 0 || y >= img.h)
                return 0;
            auto p = img.at(x, y);
            estimated |= p[0] == 1;
            return p[2] * 256 + p[1];
        };
        if (point) {
            int r = int(args.number("radius", 2, 0, 12)), n = 0, lo = 32768, hi = -32768;
            double sum = 0;
            for (int y = -r; y <= r; y++)
                for (int x = -r; x <= r; x++) {
                    int raw = sample(a, x, y);
                    if (!raw)
                        continue;
                    int v = raw - 32768;
                    n++;
                    sum += v;
                    lo = std::min(lo, v);
                    hi = std::max(hi, v);
                }
            JSON elevation = nullptr;
            if (n)
                elevation = {
                    {"samples", n},    {"elevation_m", std::stod(fmt("%.1f", sum / n))}, {"minimum_m", lo},
                    {"maximum_m", hi}, {"resolution_m", round(pitch * 10) / 10},         {"radius_px", r}};
            if (estimated && n)
                elevation["source"] = "补缺高程";
            return response(JSON{{"lon", a.lon}, {"lat", a.lat}, {"elevation", elevation}}.dump());
        }
        bool circle = args.get("kind") == "circle";
        need(circle || args.get("kind") == "line", "无效的测量类型");
        Geo b{args.number("lon2", 0, -180, 180), args.number("lat2", 0, -90, 90)};
        double length = circle ? args.number("radius", 0, .001, PI * radius) : lengthKm(k, a, b);
        need(circle || sin(length / radius) >= 1e-12, "请选取两个不同且不对跖的测量点");
        SamplePath path(a, b, circle);
        JSON h = JSON::array(), dist = JSON::array();
        int count = circle ? 160 : 192;
        double lo = 1e9, hi = -1e9;
        int valid = 0;
        for (int j = 0; j < count; j++) {
            double f = double(j) / (count - 1), sum = 0;
            int n = 0;
            for (int i = 0; i < (circle ? SamplePath::bearings : 1); i++) {
                Vec v = path.at(f * length / radius, i);
                int x = int((atan2(v.y, v.x) / (2 * PI) + .5) * img.w) % img.w;
                int y = std::min(img.h - 1, int((.5 - asin(std::clamp(v.z, -1., 1.)) / PI) * img.h));
                auto pixel = img.at(x, y);
                estimated |= pixel[0] == 1;
                int raw = pixel[2] * 256 + pixel[1];
                if (raw) {
                    sum += raw;
                    n++;
                }
            }
            dist.push_back(std::nearbyint(f * length * 1e6) / 1e6);
            if (!n) {
                h.push_back(nullptr);
                continue;
            }
            valid++;
            double v = (sum / n - 32768) / 1000;
            lo = std::min(lo, v);
            hi = std::max(hi, v);
            h.push_back(std::nearbyint(v * 1e5) / 1e5);
        }
        need(valid >= 2, "测量区域高程缺测");
        return response(JSON{
            {"kind", args.get("kind")},
            {"heights_km", h},
            {"distance_km", dist},
            {"min_km", lo},
            {"max_km", hi},
            {"estimated", estimated},
            {"resolution_m",
             pitch}}.dump());
    }
    Reply tile(int k, const Str& action, const Args& args) {
        int z = -1, x = -1, y = -1;
        need(sscanf(action.c_str(), "tile/%1d/%3d/%3d", &z, &x, &y) == 3 &&
                 action == fmt("tile/%d/%d/%d.jpg", z, x, y) && z >= 0 && z <= 6 && x >= 0 && y >= 0 &&
                 x < (2 << z) && y < (1 << z),
             "瓦片索引错误");
        Str t = args.get("texture", "color");
        if (!k && moon && t == "lunar") {
            if (z > 5)
                return failure("未找到月图瓦片", 404);
            auto& a = *moon->atlas;
            auto& level = a.levels[z];
            auto index = y * level.cols + x;
            return {
                Bytes(a.data.begin() + level.offsets.at(index), a.data.begin() + level.offsets.at(index + 1)),
                "image/avif"};
        }
        if (t != "color" && !metadata(k).at("health").at("textures").contains(t))
            return failure("无效的纹理来源", 404);
        Str key = Str(codes[k]) + (t == "color" ? "" : "_" + t);
        // Built-in pyramids have at most ten tiles each. Read them directly from
        // the executable or app bundle, without extracting a database at startup.
        if (!hd.tiles.contains(key) && (k || !moon)) {
            if (z > level(k))
                return failure("没有此瓦片", 404);
            auto data = bundled("Tiles/" + key + fmt("-%d-%d-%d.webp", z, x, y));
            need(data.size() > 12, "空瓦片");
            return {std::move(data), "image/webp"};
        }
        Str path = hd.tiles.contains(key) ? hd.cache(key + "_tiles.sqlite").u8string() : moon->tiles.u8string();
        Store db;
        need(sqlite3_open_v2(path.c_str(), &db.db, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK, "SQLite");
        need(sqlite3_prepare_v2(db.db, "SELECT data FROM tiles WHERE z=? AND x=? AND y=?", -1, &db.stmt,
                                nullptr) == SQLITE_OK,
             "tiles");
        sqlite3_bind_int(db.stmt, 1, z);
        sqlite3_bind_int(db.stmt, 2, x);
        sqlite3_bind_int(db.stmt, 3, y);
        if (sqlite3_step(db.stmt) != SQLITE_ROW)
            return failure("没有此瓦片", 404);
        auto p = static_cast<const uint8_t*>(sqlite3_column_blob(db.stmt, 0));
        int n = sqlite3_column_bytes(db.stmt, 0);
        need(n > 12 && p, "空瓦片");
        return {Bytes(p, p + n), p[0] == 'R' ? "image/webp" : "image/jpeg"};
    }
    Reply get(Str url) {
        try {
            auto sep = url.find('?');
            Str path = url.substr(0, sep);
            while (path.size() > 1 && path.back() == '/')
                path.pop_back();
            Args args(sep == Str::npos ? "" : url.substr(sep + 1));
            if (path == "/api/sky")
                return ephemeris(-1, args);
            if (path == "/api/moon/map")
                path = "/api/map/moon/health";
            if (path == "/api/moon/phase")
                path = "/api/map/moon/ephemeris";
            bool page = path == "/" || path == "/preview" || path == "/sky";
            for (int k = 0; k < 4; k++) {
                if (path == "/" + Str(codes[k]))
                    page = true;
                auto prefix = "/api/map/" + Str(codes[k]) + "/";
                if (path.find(prefix) != 0)
                    continue;
                auto action = path.substr(prefix.size());
                if (action == "ephemeris")
                    return ephemeris(k, args);
                if (action == "health")
                    return response(health(k).dump());
                if (action == "features")
                    return features(k, args.get("preview") == "1");
                if (action == "point" || action == "profile")
                    return heights(k, args, action == "point");
                if (action == "dem.png") {
                    if (args.get("fill") == "1" && (k != 2 || entries.contains(codes[k])))
                        return failure("该行星没有高程补缺数据", 404);
                    if (args.get("resolution") == "high" && !hd.has(k) && !entries.contains(codes[k]) &&
                        metadata(k).at("health").at("dem_variants").at("high").at("version").is_null())
                        return failure("数据文件尚未生成", 404);
                    if (!k && moon && !hd.has(k) && !entries.contains(codes[k]) &&
                        args.get("resolution") != "low")
                        return {moon->dem, "image/png"};
                    return {pngGrid(grid(k, args)), "image/png"};
                }
                if (action.find("tile/") == 0)
                    return tile(k, action, args);
            }
            if (page) {
                Str html = stringOf(bundled("Interface/index.html"));
                if (!moon)
                    html.insert(html.find("<html ") + 6, "data-moon-preview ");
                html.insert(html.find("</head>"), "<script src=\"/static/bridge.js\"></script>");
                return response(html, "text/html; charset=utf-8");
            }
            if (path == "/favicon.svg")
                return {bundled("Interface/favicon.svg"), "image/svg+xml"};
            if (path.find("/static/") == 0) {
                Str name = path.substr(8);
                if (name == jupiterName && !hd.folder.empty() && fs::is_regular_file(hd.cache(name)))
                    return {load(hd.cache(name)), "image/jpeg"};
                if (name == "jupiter-pia07782.jpg")
                    return {bundled("MapData/" + name), "image/jpeg"};
                for (int i = 5; i <= 7; i++)
                    if (name == Str(codes[i]) + "-schematic.png")
                        return {bundled("MapData/" + name), "image/png"};
                static const std::set<Str> files = {
                    "lunarmap.png",     "map.css",         "moon-ui.css", "sky.css",           "preview.css",
                    "feature-tags.css", "map.js",          "geo.js",      "observation.js",    "labels.js",
                    "workspace.js",     "map-tools.js",    "preview.js",  "sky-projection.js", "saturn.js",
                    "sky.js",           "feature-tags.js", "bridge.js"};
                if (files.count(name))
                    return {bundled("Interface/" + name), name == "lunarmap.png" ? "image/png"
                                                       : name.substr(name.size() - 3) == "css"
                                                           ? "text/css"
                                                           : "text/javascript"};
            }
            return failure("未找到资源", 404);
        } catch (const std::exception& e) {
            return failure(e.what());
        }
    }
};
inline const char* policy =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
} // namespace planet
