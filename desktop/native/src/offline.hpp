#pragma once
#include "assets.hpp"
#include <set>
namespace planet {
inline constexpr auto offlineName = "PlanetPhase-offline-data.zip";
inline constexpr auto spkName = "kernels/de440s.bsp";
inline constexpr auto venusFill = "kernels/Venus_PDS_Topo.dat";
inline constexpr auto jupiterName = "jupiter-pia07782.jpg";
inline constexpr int hdZoom[] = {4, 4, 3, 6};

inline void saveFile(const fs::path& file, const Bytes& bytes) {
    std::ofstream f(file, std::ios::binary);
    f.write((const char*)bytes.data(), bytes.size());
    f.close();
    need(bool(f), "无法写入文件，请检查可用空间和权限");
}
inline void checkGrid(const fs::path& file, int w) {
    std::ifstream f(file, std::ios::binary);
    unsigned char h[24];
    f.read((char*)h, 24);
    need(f && !memcmp(h, "\211PNG\r\n\032\n\0\0\0\rIHDR", 16) && !h[16] && !h[17] && !h[20] && !h[21] &&
             (h[18] * 256 + h[19]) == w && (h[22] * 256 + h[23]) == w / 2,
         "高程栅格尺寸或格式错误");
}
inline JSON tileInfo(const fs::path& path, int zoom, const Str& expected, bool deep) {
    Store db;
    need(sqlite3_open_v2(path.u8string().c_str(), &db.db, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK,
         "瓦片库无效");
    auto query = [&](const char* sql) {
        if (db.stmt) {
            sqlite3_finalize(db.stmt);
            db.stmt = nullptr;
        }
        need(sqlite3_prepare_v2(db.db, sql, -1, &db.stmt, nullptr) == SQLITE_OK, "无法读取瓦片目录");
    };
    query("SELECT key,value FROM metadata");
    JSON meta = JSON::object();
    auto text = [&](int i) {
        auto p = sqlite3_column_text(db.stmt, i);
        need(p && sqlite3_column_bytes(db.stmt, i) < 65536, "瓦片元数据无效");
        return Str((const char*)p);
    };
    while (sqlite3_step(db.stmt) == SQLITE_ROW) {
        auto key = text(0), v = text(1);
        if (key == "source" || key == "format" || key == "built_at" || key == "reference")
            meta[key] = v;
        if (key == "tile_size" || key == "tile_count" || key == "max_zoom" || key == "source_width" ||
            key == "source_height" || key == "fallback_mtime_ns" || key == "source_size" ||
            key == "source_mtime_ns")
            meta[key] = std::stoll(v);
    }
    need(meta["max_zoom"] == zoom && meta["tile_size"] == 512, "离线包的瓦片层级不匹配");
    if (!expected.empty())
        need(meta["source"] == expected, "纹理来源不匹配");
    if (deep) {
        query("SELECT count(*) FROM tiles WHERE z=? AND x>=0 AND y>=0 AND x<? AND y<? AND length(data)>0");
        for (int z = 0; z <= zoom; z++) {
            sqlite3_bind_int(db.stmt, 1, z);
            sqlite3_bind_int(db.stmt, 2, 2 << z);
            sqlite3_bind_int(db.stmt, 3, 1 << z);
            need(sqlite3_step(db.stmt) == SQLITE_ROW && sqlite3_column_int(db.stmt, 0) == (2 << (2 * z)),
                 "离线包的地图瓦片不完整");
            sqlite3_reset(db.stmt);
        }
    }
    meta["available"] = true;
    meta["size_bytes"] = fs::file_size(path);
    return meta;
}
struct Offline {
    fs::path folder;
    JSON tiles = JSON::object();
    Str name = "内置轻量地图";
    bool has(int k) const { return tiles.contains(codes[k]); }
    fs::path cache(const Str& file) const { return folder / "cache" / file; }
    static std::set<Str> manifest(bool lunar, const JSON& meta, bool optional) {
        std::set<Str> files;
        if (optional)
            files.insert("cache/" + Str(jupiterName));
        else {
            files.insert(spkName);
            files.insert(venusFill);
        }
        for (int k = lunar ? 0 : 1; k < 4; k++) {
            Str root = "cache/" + Str(codes[k]);
            if (optional) {
                for (auto& it : meta.at(codes[k]).at("health").at("textures").items())
                    if (it.key() != "lunar")
                        files.insert(root + "_" + it.key() + "_tiles.sqlite");
                continue;
            }
            files.insert(root + "_tiles.sqlite");
            for (auto res : {"low", "high"}) {
                files.insert(root + "_dem_" + res + ".png");
                if (k == 2)
                    files.insert(root + "_dem_" + res + "_filled.png");
            }
        }
        return files;
    }
    // Both the desktop extractor and the browser's streamed file writer
    // must enforce the same member list before writing anything.
    static std::map<Str, uint64_t> inspect(unzFile z, const JSON& meta) {
        std::map<Str, uint64_t> entries;
        bool lunar = false;
        char path[256]{};
        unz_file_info64 info{};
        auto current = [&]() {
            need(unzGetCurrentFileInfo64(z, &info, path, sizeof(path), nullptr, 0, nullptr, 0) == UNZ_OK &&
                     info.size_filename > 0 && info.size_filename < sizeof(path) && !(info.flag & 1),
                 "离线 ZIP 目录无效");
            return Str(path, info.size_filename);
        };
        for (int state = unzGoToFirstFile(z); state == UNZ_OK; state = unzGoToNextFile(z)) {
            auto key = current();
            lunar |= key.rfind("cache/moon_", 0) == 0;
            need(!entries.count(key) && entries.size() < 48 && info.uncompressed_size > 0 &&
                     info.uncompressed_size <= (4ULL << 30),
                 "离线包包含重复或异常文件");
            entries[key] = info.uncompressed_size;
        }
        auto allowed = manifest(lunar, meta, true);
        for (auto& key : manifest(lunar, meta, false)) {
            need(entries.count(key), "请选择完整的 PlanetPhase 高清离线数据 ZIP");
            allowed.insert(key);
        }
        allowed.insert("cache/mercury_bdr_tiles.sqlite");
        for (auto& e : entries)
            need(allowed.count(e.first), "离线包包含清单以外的文件");
        return entries;
    }
    static void extract(const fs::path& file, const fs::path& dest, const JSON& meta) {
        auto z = openZip(file);
        need(z, "离线包无法打开");
        struct Handle {
            unzFile z;
            ~Handle() { unzClose(z); }
        } handle{z};
        auto entries = inspect(z, meta);
        uint64_t total = 0;
        for (auto& e : entries)
            total += e.second;
        need(total <= fs::space(dest).available, "本机可用空间不足以解压离线数据包");
        fs::create_directory(dest / "cache");
        fs::create_directory(dest / "kernels");
        Bytes chunk(1024 * 1024);
        for (auto& [key, count] : entries) {
            if (key == "cache/mercury_bdr_tiles.sqlite")
                continue;
            need(unzLocateFile(z, key.c_str(), 1) == UNZ_OK && unzOpenCurrentFile(z) == UNZ_OK,
                 "无法读取压缩文件");
            std::ofstream out(dest / key, std::ios::binary);
            uint64_t n = 0;
            while (n < count) {
                int r = unzReadCurrentFile(z, chunk.data(), unsigned(chunk.size()));
                need(r > 0 && n + r <= count, "离线数据不完整");
                out.write((char*)chunk.data(), r);
                n += r;
                need(bool(out), "解压离线数据失败");
            }
            out.close();
            need(out && unzCloseCurrentFile(z) == UNZ_OK, "离线数据 CRC 校验失败");
        }
    }
    void open(const fs::path& dir, const Str& label, const JSON& meta, bool deep) {
        name = label;
        folder = dir;
        bool lunar = fs::is_regular_file(cache("moon_tiles.sqlite"));
        need(fs::file_size(dir / venusFill) == 524160, "金星 PDS 补缺文件不完整");
        need(sha256(load(dir / spkName)) ==
                 "c1c7feeab882263fc493a9d5a5b2ddd71b54826cdf65d8d17a76126b260a49f2",
             "高清包星历校验失败");
        for (int k = lunar ? 0 : 1; k < 4; k++) {
            Str key = codes[k];
            tiles[key] = tileInfo(cache(key + "_tiles.sqlite"), hdZoom[k], "", deep);
            for (auto& it : meta.at(key).at("health").at("textures").items()) {
                auto variant = key + "_" + it.key();
                auto file = cache(variant + "_tiles.sqlite");
                if (fs::is_regular_file(file))
                    tiles[variant] = tileInfo(file, hdZoom[k], it.value().at("color").at("name"), deep);
            }
            for (auto res : {"high", "low"}) {
                int w = res[0] == 'h' ? 4096 : 1024;
                checkGrid(cache(key + "_dem_" + res + ".png"), w);
                if (k == 2)
                    checkGrid(cache(key + "_dem_" + res + "_filled.png"), w);
            }
        }
        if (fs::is_regular_file(cache(jupiterName))) {
            auto img = load(cache(jupiterName));
            need(img.size() > 3 && img[0] == 255 && img[1] == 216 && img[2] == 255, "木星云图格式无效");
        }
    }
};
} // namespace planet
