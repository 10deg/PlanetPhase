#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>
#include "erfa.h"
#include "terms.hpp"
#include <ctime>
#include <memory>
#include <utility>
#include <functional>
#include <map>
#include <limits>
#include <filesystem>
#include <fstream>

namespace planet {
constexpr double PI = 3.141592653589793, DEG = PI / 180, C = 299792.458;
struct Vec {
    double x, y, z;
    Vec operator+(Vec b) const { return {x + b.x, y + b.y, z + b.z}; }
    Vec operator-(Vec b) const { return {x - b.x, y - b.y, z - b.z}; }
    Vec operator*(double s) const { return {x * s, y * s, z * s}; }
    double dot(Vec b) const { return x * b.x + y * b.y + z * b.z; }
    double length() const { return std::sqrt(dot(*this)); }
    Vec unit() const { return *this * (1 / length()); }
    Vec cross(Vec b) const { return {y * b.z - z * b.y, z * b.x - x * b.z, x * b.y - y * b.x}; }
};
inline void need(bool b, const char* what) {
    if (!b)
        throw std::runtime_error(what);
}
using Bytes = std::vector<uint8_t>;
// Only built-in files go through this accessor. User imports always use load().
Bytes bundled(const std::string& name);
inline Bytes load(const std::filesystem::path& path, size_t limit = 300000000) {
    std::ifstream in(path, std::ios::binary | std::ios::ate);
    auto n = in.tellg();
    need(n > 0 && uint64_t(n) <= limit, "文件不存在、为空或超过读取上限");
    Bytes b(static_cast<size_t>(n));
    in.seekg(0);
    in.read(reinterpret_cast<char*>(b.data()), n);
    need(bool(in), "无法完整读取数据文件");
    return b;
}
template <class T> T get(const Bytes& b, size_t pos) {
    need(pos <= b.size() && b.size() - pos >= sizeof(T), "data range");
    T v;
    std::memcpy(&v, b.data() + pos, sizeof(T));
    return v;
}
// JPL DAF files. Use the last matching target / centre pair, as jplephem does.
// Both type 2 and type 3 hold the position series first.
struct Ephemeris {
    struct Segment {
        int target, center;
        size_t offset;
        double start, dt, from, to;
        int stride, records, n;
    };
    Bytes data;
    std::vector<Segment> segs;
    bool big = false;
    int64_t startUTC, endUTC;
    template <class T> T read(size_t off) const {
        T v = get<T>(data, off);
        if (big) {
            auto a = reinterpret_cast<uint8_t*>(&v);
            std::reverse(a, a + sizeof(v));
        }
        return v;
    }
    static int integral(double x, int hi) {
        need(x >= 0 && x <= hi && x == std::floor(x), "SPK 数值或索引无效");
        return int(x);
    }
    static constexpr int parent(int i) {
        return i == 199 ? 1 : i == 299 ? 2 : (i == 399 || i == 301) ? 3 : 0;
    }
    const Segment* segment(int id) const {
        for (auto s = segs.rbegin(); s != segs.rend(); s++)
            if (s->target == id)
                return &*s;
        return nullptr;
    }
    explicit Ephemeris(const std::filesystem::path& path) : Ephemeris(load(path, 1024ULL * 1024 * 1024)) {}
    explicit Ephemeris(Bytes bytes) : data(std::move(bytes)) {
        need(data.size() > 1024 && !memcmp(data.data(), "DAF/SPK", 7), "请选择 JPL 行星星历 .bsp 文件");
        big = !memcmp(data.data() + 88, "BIG-IEEE", 8);
        need((big || !memcmp(data.data() + 88, "LTL-IEEE", 8)) && read<int>(8) == 2 && read<int>(12) == 6,
             "SPK 格式错误");
        int rec = read<int>(76);
        for (int block = 0; rec > 0; block++) {
            need(rec <= int(data.size() / 1024) && block < 4096, "SPK 目录不完整");
            size_t base = size_t(rec - 1) * 1024;
            int total = integral(read<double>(base + 16), 25);
            for (int i = 0; i < total; i++) {
                size_t p = base + 24 + i * 40;
                int id = read<int>(p + 16), center = read<int>(p + 20);
                if (!((id >= 1 && id <= 8) || id == 10 || id == 199 || id == 299 || id == 301 || id == 399) ||
                    center != parent(id))
                    continue;
                int type = read<int>(p + 28);
                need(read<int>(p + 24) == 1 && (type == 2 || type == 3),
                     "星历需要 ICRF 坐标与 SPK 2/3 型数据段");
                int first = read<int>(p + 32), last = read<int>(p + 36);
                need(first >= 1 && last > first + int64_t(3) && size_t(last) <= data.size() / 8,
                     "SPK 段长度无效");
                size_t offset = (size_t(first) - 1) * 8, end = size_t(last) * 8;
                int stride = integral(read<double>(end - 16), 4096),
                    records = integral(read<double>(end - 8), int(data.size() / 8));
                double dt = read<double>(end - 24), start = read<double>(end - 32), a = read<double>(p),
                       z = read<double>(p + 8);
                int components = type == 2 ? 3 : 6;
                need(std::isfinite(dt) && dt > 0 && std::isfinite(start) && std::isfinite(a) &&
                         std::isfinite(z) && z > a && a >= start - .001 && z <= start + dt * records + .001 &&
                         stride >= components + 2 && (stride - 2) % components == 0 && records > 0 &&
                         offset + size_t(stride) * records * 8 == end - 32,
                     "SPK 数据段无效");
                segs.push_back(
                    {id, center, offset, start, dt, a, z, stride, records, (stride - 2) / components});
            }
            rec = integral(read<double>(base), int(data.size() / 1024));
        }
        double a = -1e14, z = 1e14;
        for (int id : {10, 3, 399, 301, 1, 199, 2, 299, 4}) {
            auto s = segment(id);
            need(s, "星历必须包含太阳、地球、月球、水星、金星和火星");
            a = std::max(a, s->from);
            z = std::min(z, s->to);
        }
        need(z - a >= .2 * 86400, "星历各天体没有共同覆盖时段");
        constexpr double epoch = 946728000.;
        double start = std::max(-5364662400., epoch + a + (segment(8) ? .25 : .05) * 86400);
        double end = std::min(7289654400., epoch + z - .05 * 86400);
        need(end > start, "星历未覆盖 1800 至 2200 年");
        startUTC = int64_t(ceil(start - .00001));
        endUTC = int64_t(ceil(end - .00001));
        for (int id : {10, 399, 301, 199, 299, 4}) {
            auto v = position(id, (a + z) / 2);
            need(v.length() > 0 && std::isfinite(v.length()), "SPK 位置无效");
        }
    }
    bool covers(int id, double t) const {
        auto s = segment(id);
        return s && t >= s->from && t < s->to;
    }
    Vec position(int id, double t) const {
        if (!id)
            return {};
        const auto* sp = segment(id);
        if (id >= 5 && id <= 8 && (!sp || t < sp->from || t >= sp->to)) {
            double pv[2][3];
            need(eraPlan94(2451545., t / 86400, id, pv) >= 0, "外行星位置不可用");
            return position(10, t) + Vec{pv[0][0], pv[0][1], pv[0][2]} * 149597870.7;
        }
        need(sp && t >= sp->from && t <= sp->to, "日期超出星历范围");
        const auto& s = *sp;
        int record = integral(std::floor((t - s.start) / s.dt), s.records);
        size_t p = s.offset + size_t(std::min(record, s.records - 1)) * s.stride * 8;
        double radius = read<double>(p + 8), x = (t - read<double>(p)) / radius;
        need(radius > 0 && std::isfinite(radius) && fabs(x) <= 1.000001, "SPK 多项式区间无效");
        double v[3]{};
        for (int c = 0; c < 3; c++) {
            double a = 0, b = 0;
            size_t k = p + 16 + 8 * c * s.n;
            for (int j = s.n - 1; j > 0; j--) {
                double next = 2 * x * a - b + read<double>(k + 8 * j);
                b = a;
                a = next;
            }
            v[c] = x * a - b + read<double>(k);
            need(std::isfinite(v[c]), "星历数据含无效数值");
        }
        return Vec{v[0], v[1], v[2]} + position(s.center, t);
    }
    double emission(int id, double t, Vec origin) const {
        double s = t;
        for (int k = 0; k < 4; k++)
            s = t - (position(id, s) - origin).length() / C;
        return s;
    }
};
struct Clock {
    double t;
    Vec observer, zenith, localEast;
    eraASTROM astrom;
};
inline Clock station(const Ephemeris& eph, const Bytes& eop, int yy, int mm, int dd, int hh, int mn, int ss,
                     double lat = 39.9, double lon = 116.4, double height = 0) {
    double a, b, tai1, tai2, tt1, tt2, tdb1, tdb2, u1, u2;
    need(eraDtf2d("UTC", yy, mm, dd, hh, mn, ss, &a, &b) >= 0, "UTC");
    need(eop.size() >= 28, "IERS table");
    double n = a - 2400000.5 + b - get<int>(eop, 0);
    const int count = int((eop.size() - 4) / 12);
    need(count >= 2, "IERS table");
    int index = std::clamp(int(std::floor(n)), 0, count - 2);
    double fraction = std::clamp(n - index, 0., 1.);
    auto field = [&](int c, double scale) {
        double v = get<int>(eop, 4 + 12 * index + 4 * c) / scale,
               delta = get<int>(eop, 16 + 12 * index + 4 * c) / scale - v;
        if (c == 2 && n < count - 1)
            delta -= std::round(delta);
        return v + delta * fraction;
    };
    const double xp = (n >= count - 1 ? .035 : field(0, 1e6)) * DEG / 3600,
                 yp = (n >= count - 1 ? .29 : field(1, 1e6)) * DEG / 3600;
    eraUtcut1(a, b, field(2, 1e7), &u1, &u2);
    eraUtctai(a, b, &tai1, &tai2);
    eraTaitt(tai1, tai2, &tt1, &tt2);
    double dtr = eraDtdb(tt1, tt2, b, 0, 0, 0);
    eraTttdb(tt1, tt2, dtr, &tdb1, &tdb2);
    double t = ((tdb1 - 2451545.) + tdb2) * 86400.;
    double rot[3][3], xyz[3], r[3], north[3], local[3];
    eraC2t06a(tt1, tt2, u1, u2, xp, yp, rot);
    eraGd2gc(1, lon * DEG, lat * DEG, height, xyz);
    eraS2c(lon * DEG, lat * DEG, local);
    eraTrxp(rot, xyz, r);
    eraTrxp(rot, local, north);
    double localEast[3], east[3];
    eraS2c(lon * DEG + PI / 2, 0, localEast);
    eraTrxp(rot, localEast, east);
    Vec horizontal = {east[0], east[1], east[2]};
    Vec v = horizontal * (hypot(xyz[0], xyz[1]) * 7.292115e-5);
    double pv[2][3] = {{r[0], r[1], r[2]}, {v.x, v.y, v.z}};
    eraASTROM astrom{};
    // Match the original desktop worker: explicit SPK for light travel and body
    // geometry, ERFA's Earth ephemeris for the ICRS to observer-frame conversion.
    eraApcs13(tdb1, tdb2, pv, &astrom);
    return {t,
            eph.position(399, t) + Vec{r[0], r[1], r[2]} * .001,
            {north[0], north[1], north[2]},
            horizontal,
            astrom};
}
struct Frame {
    Vec prime, east, pole;
    Vec project(Vec a) const { return {prime.dot(a), east.dot(a), pole.dot(a)}; }
};
template <size_t N> double periodic(const double (&a)[N][3], double t, bool cosine = false) {
    double v = 0;
    for (auto& row : a) {
        double x = (row[0] + row[1] * t) * DEG;
        v += row[2] * (cosine ? std::cos(x) : std::sin(x));
    }
    return v;
}
inline Frame frame(int k, double d) {
    double T = d / 36525, ra, dec, w;
    if (k == 0) {
        ra = 269.9949 + .0031 * T;
        dec = 66.5392 + .013 * T;
        w = 38.3213 + 13.17635815 * d - 1.4e-12 * d * d;
        for (const auto& row : MOON_ROTATION) {
            double a = (row[0] + row[1] * T) * DEG;
            ra += row[2] * sin(a);
            dec += row[3] * cos(a);
            w += row[4] * sin(a);
        }
    } else if (k == 1) {
        ra = 281.0103 - .0328 * T;
        dec = 61.4155 - .0049 * T;
        w = 329.5988 + 6.1385108 * d + periodic(MERCURY_LIBRATION, d);
    } else if (k == 2) {
        ra = 272.76;
        dec = 67.16;
        w = 160.2 - 1.4813688 * d;
    } else if (k == 3) {
        ra = 317.269202 - .10927547 * T + periodic(MARS_RA, T);
        dec = 54.432516 - .05827105 * T + periodic(MARS_DEC, T, true);
        w = 176.049863 + 350.891982443297 * d + periodic(MARS_PM, T);
    } else if (k == 4) {
        ra = 268.056595 - .006499 * T;
        dec = 64.495303 + .002413 * T;
        w = 284.95 + 870.536 * d;
        for (const auto& row : JUPITER_POLE) {
            double x = (row[0] + row[1] * T) * DEG;
            ra += row[2] * sin(x);
            dec += row[3] * cos(x);
        }
    } else if (k == 5) {
        ra = 40.589 - .036 * T;
        dec = 83.537 - .004 * T;
        w = 0;
    } else if (k == 6) {
        ra = 257.311;
        dec = -15.175;
        w = 0;
    } else if (k == 7) {
        double x = (357.85 + 52.316 * T) * DEG;
        ra = 299.36 + .7 * sin(x);
        dec = 43.46 - .51 * cos(x);
        w = 0;
    } else {
        ra = 0;
        dec = 90;
        w = 0;
    }
    ra *= DEG;
    dec *= DEG;
    w = std::fmod(w, 360.) * DEG;
    Vec pole{cos(dec) * cos(ra), cos(dec) * sin(ra), sin(dec)}, node{-sin(ra), cos(ra), 0};
    Vec prime = node * cos(w) + pole.cross(node) * sin(w);
    return {prime, pole.cross(prime), pole};
}
constexpr int bodyIds[] = {301, 199, 299, 4, 5, 6, 7, 8, 10};

constexpr double radii[] = {1737.4, 2439.4, 6051.8, 3396.19, 71492, 60268, 25559, 24764, 695700};
constexpr const char* names[] = {"月球", "水星", "金星", "火星", "木星", "土星", "天王星", "海王星", "太阳"};
constexpr const char* codes[] = {"moon",   "mercury", "venus",   "mars", "jupiter",
                                 "saturn", "uranus",  "neptune", "sun"};
using Str = std::string;
namespace fs = std::filesystem;
template <class... T> Str fmt(const char* f, T... args) {
    char buf[512];
    int n = std::snprintf(buf, sizeof buf, f, args...);
    return n > 0 ? Str(buf, std::min(n, 511)) : Str{};
}
inline double wrap(double x) {
    return x - 360 * floor((x + 180) / 360);
}
inline double turn(double x) {
    return x - 360 * floor(x / 360);
}
inline double sineAngle(double x) {
    return asin(std::clamp(x, -1., 1.)) / DEG;
}
inline double angle(Vec a, Vec b) {
    return atan2(a.cross(b).length(), a.dot(b)) / DEG;
}
struct Geo {
    double lon = 0, lat = 0;
};
inline Vec sphere(Geo g) {
    double c = cos(g.lat * DEG);
    return {c * cos(g.lon * DEG), c * sin(g.lon * DEG), sin(g.lat * DEG)};
}
inline Geo geographic(Vec r) {
    return {atan2(r.y, r.x) / DEG, atan2(r.z, hypot(r.x, r.y)) / DEG};
}
struct Date {
    int year, month, day, hour, minute, second;
    static Date from(int64_t utc) {
        int rem = int((utc % 86400 + 86400) % 86400);
        Date d{};
        double fraction = 0;
        need(eraJd2cal(2440587.5, double((utc - rem) / 86400), &d.year, &d.month, &d.day, &fraction) == 0,
             "日期超出范围");
        d.hour = rem / 3600;
        d.minute = rem / 60 % 60;
        d.second = rem % 60;
        return d;
    }
    int64_t seconds() const {
        double jd, mjd;
        need(eraCal2jd(year, month, day, &jd, &mjd) == 0 && hour >= 0 && hour < 24 && minute >= 0 &&
                 minute < 60 && second >= 0 && second < 60,
             "无效的观测日期时间");
        return int64_t(mjd - 40587) * 86400 + hour * 3600 + minute * 60 + second;
    }
    Str date() const { return fmt("%04d-%02d-%02d", year, month, day); }
    Str time() const { return fmt("%02d:%02d:%02d", hour, minute, second); }
};
struct Site {
    double lat = 39.9, lon = 116.4, height = 0, zone = 8;
    int64_t utc = std::time(nullptr);
    int offset() const { return int(std::round(zone * 3600)); }
    Date local() const { return Date::from(utc + offset()); }
};
struct Phase {
    Vec up, sun, east, north, celestial, zenith;
    double distance, fraction, altitude, diameter, azimuth, magnitude, elongation, ra, dec, speed;
    double solarDistance;
};
inline const char* phaseName(double age, double fraction, double longitude) {
    if (fraction >= .99)
        return "满月";
    if (fraction <= .01)
        return "新月";
    if (age < 0)
        age = longitude * 29.53059 / 360.;
    constexpr double ends[] = {1, 6.5, 8.5, 13.5, 15.5, 20.5, 22.5, 28.5};
    constexpr const char* names[] = {"新月",   "蛾眉月", "上弦月", "盈凸月", "满月",
                                     "亏凸月", "下弦月", "残月",   "新月"};
    return names[std::upper_bound(std::begin(ends), std::end(ends), age) - std::begin(ends)];
}
inline double magnitude(int k, double a, double km, double solar) {
    if (k == 0)
        return -12.73 + .026 * a + 4e-9 * pow(a, 4) + 5 * log10(km / 384400);
    double v = 0;
    if (k == 1)
        v = -.613 +
            a * (.063280 +
                 a * (-.0016336 + a * (3.3644e-5 + a * (-3.4265e-7 + a * (1.6893e-9 - a * 3.0334e-12)))));
    if (k == 2)
        v = a <= 163.7 ? -4.384 + a * (-.001044 + a * (.0003687 + a * (-2.814e-6 + a * 8.938e-9)))
                       : 236.05828 - 2.81914 * a + .00839034 * a * a;
    if (k == 3)
        v = -1.601 + .02267 * a - .0001302 * a * a;
    constexpr double AU = 149597870.7;
    return v + 5 * log10(solar / AU * km / AU);
}
inline Vec tangent(Vec up, Vec ref) {
    Vec n = ref - up * up.dot(ref);
    if (n.length() < 1e-10) {
        Vec axis = fabs(up.y) < .9 ? Vec{0, 1, 0} : Vec{1, 0, 0};
        n = axis - up * axis.dot(up);
    }
    return n.unit();
}
struct Events {
    int64_t rise = 0, transit = 0, set = 0, next = 0;
    double high = 0;
};
struct Astronomy {
    Ephemeris eph{bundled("MapData/de440s.bsp")};
    Bytes eop = bundled("MapData/eop.bin");
    Clock at(const Site& s, int64_t utc) const {
        Date d = Date::from(utc);
        return station(eph, eop, d.year, d.month, d.day, d.hour, d.minute, d.second, s.lat, s.lon, s.height);
    }
    Vec apparent(Vec center, const Clock& c, double* distance = nullptr) const {
        auto a = c.astrom;
        Vec ray = center - Vec{a.eb[0], a.eb[1], a.eb[2]} * 149597870.7;
        if (distance)
            *distance = ray.length();
        Vec p = ray.unit();
        Vec q = Vec{a.eh[0], a.eh[1], a.eh[2]} * a.em + ray * (1 / 149597870.7);
        q = q.length() > 1e-10 ? q.unit() : p;
        double src[3] = {p.x, p.y, p.z}, sun[3] = {q.x, q.y, q.z}, natural[3], proper[3];
        eraLd(1, src, sun, a.eh, a.em, 1e-6, natural);
        eraAb(natural, a.v, a.em, a.bm1, proper);
        return {proper[0], proper[1], proper[2]};
    }
    Phase observe(int k, const Clock& c) const {
        int id = bodyIds[k];
        double t = eph.emission(id, c.t, c.observer);
        Vec center = eph.position(id, t);
        Vec solar = eph.position(10, eph.emission(10, c.t, c.observer));
        Vec diff = c.observer - center;
        // For the sky-only bodies the illumination below uses the apparent
        // Sun. A second light-time iteration out to Neptune would need data
        // from before the first supported UTC day.
        double solarTime = k >= 4 ? t : eph.emission(10, t, center);
        Vec light = k == 8 ? diff : eph.position(10, solarTime) - center;
        double distance;
        Vec view = apparent(center, c, &distance);
        // Sky markers use apparent sight lines for both the body and the Sun.
        // The four terrain maps use geometric vectors for the surface lighting.
        if (k >= 4) {
            double sd;
            Vec direction = apparent(solar, c, &sd);
            diff = view * (-distance);
            light = k == 8 ? diff : direction * sd + diff;
        }
        Frame f = frame(k, t / 86400);
        Vec up = f.project(diff.unit()), sun = f.project(light.unit());
        Vec north = tangent(up, {0, 0, 1}), east = north.cross(up);
        double az = turn(atan2(view.dot(c.localEast), view.dot(c.zenith.cross(c.localEast))) / DEG);
        Geo eq = geographic(view);
        Vec vel = (eph.position(id, t + 1) - eph.position(id, t - 1) - eph.position(10, solarTime + 1) +
                   eph.position(10, solarTime - 1)) *
                  .5;
        return {up,
                sun,
                east,
                north,
                tangent(up, f.project({0, 0, 1})),
                tangent(up, f.project(c.zenith)),
                diff.length(),
                std::clamp((1 + up.dot(sun)) * .5, 0., 1.),
                sineAngle(view.dot(c.zenith)),
                7200 * sineAngle(radii[k] / diff.length()),
                az,
                k < 4 ? magnitude(k, angle(up, sun), diff.length(), light.length()) : 0,
                angle(view, apparent(solar, c)),
                turn(eq.lon),
                eq.lat,
                vel.length(),
                light.length()};
    }
    Phase geocentric(int k, Clock c) const {
        c.observer = eph.position(399, c.t);
        return observe(k, c);
    }
    double moonAge(const Clock& c, double* longitude = nullptr) const {
        auto separation = [&](double t) {
            double mat[3][3];
            eraEcm06(2451545., t / 86400, mat);
            auto lon = [&](int id) {
                Vec p = eph.position(id, t) - eph.position(399, t);
                double in[] = {p.x, p.y, p.z}, out[3];
                eraRxp(mat, in, out);
                return atan2(out[1], out[0]) / DEG;
            };
            return turn(lon(301) - lon(10));
        };
        double difference = separation(c.t);
        if (longitude)
            *longitude = difference;
        double age = difference * 29.53059 / 360;
        for (int i = 0; i < 7; i++) {
            double t = c.t - 86400 * age;
            if (t < eph.startUTC - 946728000. + 69 || !eph.covers(301, t))
                return -1;
            double diff = wrap(separation(t));
            if (fabs(diff) < .0001)
                break;
            age += diff * 29.53059 / 360;
        }
        return std::max(0., age);
    }
    Events passage(int k, const Site& s, bool upper = true, bool refract = true, bool highest = false) const {
        using Time = int64_t;
        constexpr Time span = 13 * 3600;
        auto value = [&](Time u, int mode) {
            Clock c = at(s, u);
            double dist;
            Vec v = apparent(eph.position(bodyIds[k], eph.emission(bodyIds[k], c.t, c.observer)), c, &dist);
            if (mode == 1)
                return c.localEast.dot(v);
            double alt = sineAngle(c.zenith.dot(v));
            if (mode == 2)
                return alt;
            return alt + (upper ? sineAngle(radii[k] / dist) : 0) +
                   (refract ? 34.341 / 60 * (1013. / 1010) : 0.);
        };
        auto sample = [&](Time u, int mode) {
            return mode == 1 && highest ? value(u + 3, 2) - value(u - 3, 2) : value(u, mode);
        };
        auto crossings = [&](Time start, Time end, int mode, auto hit) {
            constexpr Time step = 240;
            double prev = sample(start, mode);
            for (Time i = start; i < end;) {
                Time j = std::min(i + step, end);
                double curr = sample(j, mode);
                if ((prev >= 0) != (curr >= 0)) {
                    Time a = i, b = j;
                    while (b - a > 1) {
                        Time m = (a + b) / 2;
                        if ((sample(m, mode) >= 0) == (curr >= 0))
                            b = m;
                        else
                            a = m;
                    }
                    // Report the crossing rounded to the nearest second, as in the UI.
                    hit(std::abs(sample(a, mode)) < std::abs(sample(b, mode)) ? a : b, curr >= 0);
                }
                i = j;
                prev = curr;
            }
        };
        Events e;
        try {
            crossings(s.utc - span, s.utc + span, 1, [&](Time t, bool rising) {
                if (!rising && (!e.transit || llabs(t - s.utc) < llabs(e.transit - s.utc)))
                    e.transit = t;
            });
            Time pivot = e.transit ? e.transit : s.utc;
            if (e.transit)
                e.high = value(e.transit, 2);
            std::vector<Time> rises;
            crossings(pivot - span, std::max(pivot + span, s.utc + 30 * 3600), 0, [&](Time t, bool rising) {
                if (rising) {
                    rises.push_back(t);
                    if (t <= pivot)
                        e.rise = t;
                } else if (t >= pivot && t <= pivot + span && !e.set)
                    e.set = t;
            });
            for (auto t : rises)
                if (t > std::max(s.utc, e.rise)) {
                    e.next = t;
                    break;
                }
        } catch (const std::runtime_error&) {
            return {};
        } // Insufficient coverage at ephemeris edges.
        return e;
    }
};
} // namespace planet
