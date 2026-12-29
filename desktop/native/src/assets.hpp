#pragma once
#include "astronomy.hpp"
#include <nlohmann/json.hpp>
#include <unzip.h>
#include <map>
#include <fstream>
#ifdef _WIN32
#include <winsqlite/winsqlite3.h>
#include <iowin32.h>
#else
#include <sqlite3.h>
#endif
namespace planet {
using JSON = nlohmann::json;
using u8 = uint8_t;
struct Image {
    int w = 0, h = 0;
    Bytes pixels;
    void resize(int width, int height) {
        need(width > 0 && height > 0 && width <= 8192 && height <= 4096, "image extent");
        w = width;
        h = height;
        pixels.resize(size_t(w) * h * 4);
    }
    uint8_t* at(int x, int y) { return pixels.data() + 4 * (size_t(y) * w + x); }
    const uint8_t* at(int x, int y) const { return pixels.data() + 4 * (size_t(y) * w + x); }
};
// PH01 stores the two height bytes as a reversible 16-bit prediction
// residual. The third channel (validity / fill flags) is kept verbatim.
inline Image unpackDEM(const std::string& path) {
    Bytes data = bundled(path);
    need(data.size() > 12 && !std::memcmp(data.data(), "PH01", 4), "DEM header");
    Image out;
    out.resize(get<uint32_t>(data, 4), get<uint32_t>(data, 8));
    const int count = out.w * out.h;
    Bytes buf(3 * count);
    uLongf bytes = static_cast<uLongf>(buf.size());
    need(uncompress(buf.data(), &bytes, data.data() + 12, uLong(data.size() - 12)) == Z_OK &&
             bytes == buf.size(),
         "DEM stream");
    auto& p = out.pixels;
    auto value = [&](int i) { return 256 * p[i * 4 + 2] + p[i * 4 + 1]; };
    for (int y = 0, i = 0; y < out.h; y++) {
        int left = 0, diag = 0;
        for (int x = 0; x < out.w; x++, i++) {
            int up = y ? value(i - out.w) : 0;
            int estimate = std::clamp(left + up - diag, std::min(left, up), std::max(left, up));
            int u = buf[i] + 256 * buf[count + i];
            left = uint16_t(estimate + ((u >> 1) ^ -(u & 1)));
            diag = up;
            p[i * 4 + 2] = uint8_t(left >> 8);
            p[i * 4 + 1] = uint8_t(left);
            p[i * 4] = buf[2 * count + i];
            p[i * 4 + 3] = 255;
        }
    }
    // The filled Venus grid is a bit-wise difference from its unfilled pair.
    const auto suffix = path.rfind("_filled.phz");
    if (suffix != std::string::npos && suffix + 11 == path.size()) {
        auto orig = unpackDEM(path.substr(0, suffix) + ".phz");
        need(out.w == orig.w && out.h == orig.h, "DEM pair");
        for (size_t i = 0; i < p.size(); i++)
            if (i % 4 != 3)
                p[i] ^= orig.pixels[i];
    }
    return out;
}
struct Store {
    sqlite3* db = nullptr;
    sqlite3_stmt* stmt = nullptr;
    ~Store() {
        if (stmt)
            sqlite3_finalize(stmt);
        if (db)
            sqlite3_close(db);
    }
};
inline unzFile openZip(const fs::path& path) {
#ifdef _WIN32
    zlib_filefunc64_def io{};
    fill_win32_filefunc64W(&io);
    return unzOpen2_64(path.c_str(), &io);
#else
    return unzOpen64(path.c_str());
#endif
}
inline Bytes readzip(const fs::path& name, const char* member) {
    struct OpenZip {
        unzFile file;
        ~OpenZip() {
            if (file)
                unzClose(file);
        }
    } archive{openZip(name)};
    unzFile z = archive.file;
    need(z && unzLocateFile(z, member, 1) == UNZ_OK, member);
    unz_file_info64 info{};
    need(unzGetCurrentFileInfo64(z, &info, nullptr, 0, nullptr, 0, nullptr, 0) == UNZ_OK &&
             info.uncompressed_size > 0 && info.uncompressed_size < 128 * 1024 * 1024,
         "ZIP directory");
    Bytes data(size_t(info.uncompressed_size));
    need(unzOpenCurrentFile(z) == UNZ_OK, "compressed member");
    int n = unzReadCurrentFile(z, data.data(), unsigned(data.size()));
    need(n == int(data.size()) && unzCloseCurrentFile(z) == UNZ_OK, "ZIP CRC");
    return data;
}
// The shipping SLDEM .lmap contains six sequential, uncompressed .atlas
// members. Read only this specific layout and keep the source ZIP unmodified.
struct Atlas {
    struct Level {
        std::vector<size_t> offsets;
        int tile, cols, rows;
    };
    Bytes data;
    Level levels[6];
    explicit Atlas(Bytes bytes) : data(std::move(bytes)) {
        size_t p = 0;
        for (int z = 0; z < 6; z++) {
            need(get<uint32_t>(data, p) == 0x04034b50 && get<uint16_t>(data, p + 8) == 0, "atlas ZIP member");
            auto size = get<uint32_t>(data, p + 18);
            auto nameLen = get<uint16_t>(data, p + 26);
            auto body = p + 30 + nameLen + get<uint16_t>(data, p + 28);
            need(body + size <= data.size() && size == get<uint32_t>(data, p + 22) && size >= 40 &&
                     std::string((const char*)data.data() + p + 30, nameLen) ==
                         "z" + std::to_string(z) + ".atlas",
                 "atlas entry");
            need(!memcmp(data.data() + body, "LMN1", 4), "atlas format");
            auto& l = levels[z];
            l.cols = 2 << z;
            l.rows = 1 << z;
            l.tile = z == 5 ? 341 : 256;
            need(int(get<uint32_t>(data, body + 4)) == l.cols &&
                     int(get<uint32_t>(data, body + 8)) == l.rows &&
                     int(get<uint32_t>(data, body + 12)) == l.tile,
                 "atlas shape");
            const int n = l.cols * l.rows;
            size_t prev = 16 + 8 * (n + 1);
            for (int i = 0; i <= n; i++) {
                auto off = get<uint64_t>(data, body + 16 + i * 8);
                need(off <= size && (i == 0 ? off == prev : off >= prev + 12), "atlas index");
                l.offsets.push_back(body + off);
                prev = off;
            }
            need(prev == size, "atlas coverage");
            p = body + size;
        }
    }
};
Str sha256(const Bytes& data);
Image decodeImage(const Bytes& bytes, bool raw = false);
fs::path temporaryDB(const Bytes& data);
fs::path profileFile();
// The executable sets its parent directory before creating the service.
inline fs::path dataDirectory() { return fs::current_path() / "Data"; }
inline constexpr auto moonPackage = "PlanetPhase-moon-map.zip";
} // namespace planet
