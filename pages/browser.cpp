// The worker owns one desktop Service and its virtual filesystem. All JSON,
// tile, photometry, profile and event results follow the native API.
#include <emscripten.h>
#include "service.hpp"
#include "picosha2.h"
#define STBI_ONLY_PNG
#define STBI_NO_STDIO
#define STBI_MAX_DIMENSIONS 8192
#define STB_IMAGE_IMPLEMENTATION
#include "stb_image.h"

namespace planet {
Bytes bundled(const Str& name) { return load(fs::path("/builtin") / name); }

Str sha256(const Bytes& data) { return picosha2::hash256_hex_string(data); }

fs::path temporaryDB(const Bytes& data) {
    fs::path path = fs::path("/tmp") / (assetID() + ".sqlite");
    saveFile(path, data);
    return path;
}

Image decodeImage(const Bytes& data, bool) {
    int w, h, channels;
    need(stbi_info_from_memory(data.data(), data.size(), &w, &h, &channels) &&
             (w == 1024 || w == 4096) && h == w / 2 && channels == 3, "高程 PNG 无效");
    Image out;
    out.resize(w, h);
    auto p = stbi_load_from_memory(data.data(), data.size(), &w, &h, &channels, 4);
    need(p, "无法读取高程 PNG");
    for (size_t i = 0; i < out.pixels.size(); i += 4) {
        out.pixels[i] = p[i + 2];
        out.pixels[i+1] = p[i+1];
        out.pixels[i+2] = p[i];
        out.pixels[i+3] = 255;
    }
    stbi_image_free(p);
    return out;
}

static std::unique_ptr<Service> app;
static Reply result;

// Stream large HD packs from a read-only File to private browser storage.
// The 4 GiB per-member limit and all archive checks are shared with desktop.
struct Archive {
    unzFile zip = nullptr;
    bool reading = false;
    std::map<Str, uint64_t> files;
    uint64_t remaining = 0;
    ~Archive() {
        if (reading) unzCloseCurrentFile(zip);
        if (zip) unzClose(zip);
    }
    JSON inspect() {
        zip = openZip("/input/package.zip");
        need(zip, "离线包无法打开");
        files = Offline::inspect(zip, app->meta);
        files.erase("cache/mercury_bdr_tiles.sqlite");
        return files;
    }
    void start(const Str& key) {
        need(!reading && files.count(key) && unzLocateFile(zip, key.c_str(), 1) == UNZ_OK &&
             unzOpenCurrentFile(zip) == UNZ_OK, "无法读取离线数据");
        reading = true;
        remaining = files.at(key);
    }
    Reply read() {
        need(reading && remaining, "压缩数据无效");
        Bytes buf(size_t(std::min<uint64_t>(remaining, 1024 * 1024)));
        auto n = unzReadCurrentFile(zip, buf.data(), unsigned(buf.size()));
        need(n > 0 && size_t(n) <= buf.size(), "离线数据不完整");
        buf.resize(n);
        remaining -= n;
        if (!remaining) {
            reading = false;
            need(unzCloseCurrentFile(zip) == UNZ_OK, "离线包 CRC 校验失败");
        }
        return {std::move(buf), "application/octet-stream"};
    }
};
static std::unique_ptr<Archive> archive;

static JSON control(const Str& op, const JSON& arg) {
    if (op == "init") {
        app.reset();
        app = std::make_unique<Service>();
        app->profile = "/profile";
        app->imports = "/profile/imports";
        return {{"moon", bool(app->moon)}, {"warning", app->warning}};
    }
    need(bool(app), "数据服务未启动");
    if (op == "check-moon") {
        LunarFiles check("/input", false);
        return true;
    }
    if (op == "inspect") {
        archive = std::make_unique<Archive>();
        return archive->inspect();
    }
    if (op == "member") {
        need(bool(archive), "未选择数据包");
        archive->start(arg.get<Str>());
        return true;
    }
    if (op == "close") {
        archive.reset();
        return true;
    }
    if (op == "activate") {
        Offline candidate;
        Str id = arg.at("id");
        need(id.size() == 32 && id.find_first_not_of("0123456789abcdef") == Str::npos, "无效的数据记录");
        candidate.open(fs::path("/packs") / id, arg.at("name"), app->meta, arg.value("validate", true));
        app->activate(std::move(candidate));
        app->warning.clear();
        return true;
    }
    if (op == "restore-dem") {
        auto name = arg.at("planet").get<Str>();
        auto entry = arg.at("entry");
        auto dir = app->folder(entry);
        checkGrid(dir / "high.png", 4096);
        checkGrid(dir / "low.png", 1024);
        app->entries[name] = entry;
        return true;
    }
    auto text = arg.dump();
    Selection action(Bytes(text.begin(), text.end()));
    if (action.reset()) return app->change(action);
    Str name = arg.at("name");
    if (action.spk()) {
        need(Sources::ext(name) == ".bsp", "请选择 JPL 行星星历 .bsp 文件");
        Ephemeris candidate("/input/ephemeris.bsp");
        app->astro.eph = std::move(candidate);
        app->entries["spk"] = {{"name", name}, {"asset", assetID()}};
        return app->kernel();
    }
    need(action.dem() && (Sources::ext(name) == ".tif" || Sources::ext(name) == ".tiff"),
         "请选择全球高程 GeoTIFF");
    auto answer = app->change(action, "/input/surface.tif");
    auto& entry = app->entries[action.planet];
    entry["name"] = name;
    return {{"name", name}, {"entry", entry}};
}

extern "C" {
EMSCRIPTEN_KEEPALIVE int request(const char* op, const char* payload) {
    result = {};
    try {
        Str command = op;
        if (command == "get") result = app->get(payload);
        else if (command == "read" && archive) result = archive->read();
        else result = response(control(command, JSON::parse(payload)).dump());
    } catch (const std::exception& e) {
        result = failure(e.what());
    }
    return result.status;
}
EMSCRIPTEN_KEEPALIVE const char* mime() { return result.mime.c_str(); }
EMSCRIPTEN_KEEPALIVE const u8* body() { return result.data.data(); }
EMSCRIPTEN_KEEPALIVE unsigned length() { return result.data.size(); }
EMSCRIPTEN_KEEPALIVE void releaseReply() { result = {}; }
}
} // namespace planet
