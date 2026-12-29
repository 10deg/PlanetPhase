#pragma once
#include "geotiff.hpp"
#include "offline.hpp"

namespace planet {
inline Bytes pngGrid(const Image& grid);

struct Selection {
    Str operation, planet;
    int k = -1;
    explicit Selection(const Bytes& bytes) {
        need(bytes.size() <= 4096, "无效的数据操作");
        auto value = JSON::parse(bytes);
        operation = value.at("operation").get<Str>();
        planet = value.at("planet").get<Str>();
        for (int i = 0; i < 4; i++)
            if (planet == codes[i])
                k = i;
        need(k >= 0, "无效的行星");
        need(operation == "import-offline" || operation == "import-dem" || operation == "reset-dem" ||
                 operation == "import-spk" || operation == "reset-spk",
             "无效的数据操作");
    }
    bool reset() const { return operation.rfind("reset-", 0) == 0; }
    bool dem() const { return operation == "import-dem" || operation == "reset-dem"; }
    bool spk() const { return operation == "import-spk" || operation == "reset-spk"; }
    Str title() const {
        return dem()   ? Str("导入") + names[k] + "全球高程"
               : spk() ? "导入 JPL 行星星历"
                       : "选择 PlanetPhase 离线数据包";
    }
};

inline Str assetID() {
    std::random_device random;
    Str s;
    for (int i = 0; i < 4; i++)
        s += fmt("%08x", unsigned(random()));
    return s;
}
inline void replaceFile(const fs::path& source, const fs::path& target) {
#ifdef _WIN32
    need(MoveFileExW(source.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0,
         "无法更新文件，请检查权限");
#else
    fs::rename(source, target);
#endif
}

struct StagedFolder {
    fs::path path;
    bool keep = false;
    explicit StagedFolder(const fs::path& p) : path(p) {
        need(fs::create_directory(path), "无法创建数据目录");
    }
    ~StagedFolder() {
        if (!keep) {
            std::error_code ec;
            fs::remove_all(path, ec);
        }
    }
};

struct Sources {
    Astronomy astro;
    JSON meta = JSON::parse(bundled("Interface/metadata.json"));
    Offline hd;
    fs::path profile, imports;
    JSON entries = JSON::object();
    Str warning;
    std::map<Str, Image> grids;
    fs::path folder(const JSON& e) const {
        auto id = e.at("asset").get<Str>();
        need(id.size() == 32 && id.find_first_not_of("0123456789abcdef") == Str::npos, "自定义数据记录无效");
        auto path = imports / id;
        need(!fs::is_symlink(path), "数据目录无效");
        return path;
    }
    static JSON signature(const fs::path& file) {
        return JSON::array({fs::absolute(file).u8string(), fs::file_size(file),
                            fs::last_write_time(file).time_since_epoch().count()});
    }
    static Str ext(const fs::path& p) {
        auto s = p.extension().u8string();
        for (char& c : s)
            c = char(std::tolower((unsigned char)c));
        return s;
    }
    void commit(const Str& key, JSON entry = nullptr) {
        JSON next = entries;
        next.erase(key);
        if (!entry.is_null())
            next[key] = std::move(entry);
        fs::create_directories(imports);
        auto tmp = profile / (assetID() + ".tmp");
        try {
            Str s = next.dump(2);
            saveFile(tmp, Bytes(s.begin(), s.end()));
            replaceFile(tmp, profile / "sources.json");
        } catch (...) {
            std::error_code ec;
            fs::remove(tmp, ec);
            throw;
        }
        entries.swap(next);
        // Delete only private copies created by this application after the new
        // preferences are durable. Never remove the source selected by the user.
        if (next.contains(key)) {
            try {
                auto old = folder(next[key]);
                for (auto& item : entries)
                    if (item.is_object() && item.contains("asset") &&
                        item.at("asset") == next[key].at("asset"))
                        return;
                if (fs::is_regular_file(old / ".planetphase-import")) {
                    std::error_code ec;
                    fs::remove_all(old, ec);
                }
            } catch (...) {
            }
        }
    }
    JSON kernel() const {
        const auto& ep = astro.eph;
        bool custom = entries.contains("spk");
        return {{"name", custom ? entries.at("spk").at("name") : JSON("de440s.bsp")},
                {"custom", custom},
                {"start", Date::from(ep.startUTC).date()},
                {"end", Date::from(ep.endUTC - 1).date()}};
    }
    Ephemeris defaultKernel() const {
        return hd.folder.empty() ? Ephemeris(bundled("MapData/de440s.bsp")) : Ephemeris(hd.folder / spkName);
    }
    void activate(Offline data) {
        if (!entries.contains("spk"))
            astro.eph = Ephemeris(data.folder / spkName);
        hd = std::move(data);
        grids.clear();
    }
    void importPack(const fs::path& file, const Str& key, const JSON& sig) {
        need(ext(file) == ".zip", "请选择 PlanetPhase 高清离线 ZIP");
        fs::create_directories(imports);
        auto id = assetID();
        StagedFolder stage(imports / id);
        Offline::extract(file, stage.path, meta);
        Offline data;
        Str name = file.filename().u8string();
        data.open(stage.path, name, meta, true);
        std::unique_ptr<Ephemeris> candidate;
        if (!entries.contains("spk"))
            candidate = std::make_unique<Ephemeris>(stage.path / spkName);
        saveFile(stage.path / ".planetphase-import", {'1'});
        commit(key, {{"asset", id}, {"name", name}, {"archive", sig}});
        stage.keep = true;
        hd = std::move(data);
        if (candidate)
            astro.eph = std::move(*candidate);
        warning.clear();
        grids.clear();
    }
    explicit Sources(fs::path p) : profile(std::move(p)), imports(profile / "imports") {
        if (profile.empty())
            return;
        try {
            if (fs::is_regular_file(profile / "sources.json")) {
                auto saved = JSON::parse(load(profile / "sources.json", 1024 * 1024));
                need(saved.is_object(), "数据记录无效");
                for (auto& item : saved.items()) {
                    Str key = item.key();
                    auto& e = item.value();
                    try {
                        auto path = folder(e);
                        need(fs::is_regular_file(path / ".planetphase-import") && e.at("name").is_string(),
                             "数据记录已丢失");
                        if (key == "spk")
                            astro.eph = Ephemeris(path / "custom.bsp");
                        else if (key != "offline" && key != "portable") {
                            need(key == "moon" || key == "mercury" || key == "venus" || key == "mars",
                                 "无效的天体");
                            need(e.at("resolution_m").is_number(), "高程分辨率无效");
                            checkGrid(path / "high.png", 4096);
                            checkGrid(path / "low.png", 1024);
                        }
                        entries[key] = e;
                    } catch (...) {
                        warning = "部分自定义数据无效，已恢复默认数据。";
                    }
                }
            }
        } catch (...) {
            warning = "未能读取数据设置，已保留内置地图。";
        }
        auto restore = [&](const Str& key) {
            auto& e = entries.at(key);
            Offline data;
            data.open(folder(e), e.at("name"), meta, false);
            activate(std::move(data));
        };
        try {
            auto portable = dataDirectory() / offlineName;
            if (!fs::is_regular_file(portable))
                portable = fs::current_path() / offlineName;
            if (fs::is_regular_file(portable)) {
                auto sig = signature(portable);
                if (entries.contains("portable") && entries.at("portable").at("archive") == sig) {
                    try {
                        restore("portable");
                        return;
                    } catch (...) {
                    }
                }
                importPack(portable, "portable", sig);
                return;
            }
        } catch (...) {
            warning = "高清离线数据包校验失败，已保留原地图。";
        }
        if (entries.contains("offline")) {
            try {
                restore("offline");
            } catch (...) {
                warning = "已导入的高清数据不完整，已保留内置地图。";
            }
        }
    }
    JSON change(const Selection& action, const fs::path& file = {}) {
        need(!profile.empty(), "数据目录不可用");
        if (action.reset()) {
            if (action.spk()) {
                Ephemeris original(defaultKernel());
                commit("spk");
                astro.eph = std::move(original);
                return kernel();
            }
            commit(action.planet);
            grids.clear();
            return JSON::object();
        }
        if (file.empty())
            return {{"canceled", true}};
        need(fs::is_regular_file(file), "选择的文件不可用");
        fs::create_directories(imports);
        Str name = file.filename().u8string();
        if (action.operation == "import-offline") {
            importPack(file, "offline", nullptr);
            return {{"name", name}};
        }
        auto id = assetID();
        StagedFolder stage(imports / id);
        saveFile(stage.path / ".planetphase-import", {'1'});
        JSON entry = {{"asset", id}, {"name", name}};
        if (action.spk()) {
            need(ext(file) == ".bsp", "请选择 JPL 行星星历 .bsp 文件");
            need(fs::file_size(file) <= 1024ULL * 1024 * 1024, "星历文件超过 1 GiB");
            auto dest = stage.path / "custom.bsp";
            fs::copy_file(file, dest);
            Ephemeris eph(dest);
            commit("spk", entry);
            stage.keep = true;
            astro.eph = std::move(eph);
            return kernel();
        }
        need(ext(file) == ".tif" || ext(file) == ".tiff", "请选择 GeoTIFF 高程文件");
        GlobalRaster raster(file, action.k);
        for (int width : {1024, 4096}) {
            auto path = stage.path / (width == 1024 ? "low.png" : "high.png");
            saveFile(path, pngGrid(raster.sample(width)));
            checkGrid(path, width);
        }
        entry["resolution_m"] = raster.pitch;
        commit(action.planet, entry);
        stage.keep = true;
        grids.clear();
        return {{"name", name}};
    }
};
} // namespace planet
