#pragma once
#include "assets.hpp"
#include <random>

namespace planet {
// Read one scanline at a time. Original global elevation rasters may be larger
// than 4 GiB. Both TIFF and BigTIFF support the same strip-based input here.
struct GlobalRaster {
    std::ifstream stream;
    uint64_t length;
    bool big = false, wide = false;
    int width = 0, height = 0, bytes = 0, format = 0, rows = 0;
    double west = 0, north = 0, sx = 0, sy = 0, pitch = 0, nodata = NAN;
    std::vector<double> offsets, counts;
    Bytes readFile(uint64_t at, size_t size) {
        need(at <= length && size <= length - at, "GeoTIFF 数据不完整");
        Bytes data(size);
        stream.seekg(at);
        stream.read((char*)data.data(), size);
        need(bool(stream), "无法读取高程文件");
        return data;
    }
    template <class T> T field(const Bytes& data, size_t off = 0) const {
        auto v = planet::get<T>(data, off);
        if (big) {
            auto p = (u8*)&v;
            std::reverse(p, p + sizeof(T));
        }
        return v;
    }
    uint64_t index(const Bytes& data, size_t off) const {
        return wide ? field<uint64_t>(data, off) : field<uint32_t>(data, off);
    }
    GlobalRaster(const fs::path& path, int k) : stream(path, std::ios::binary | std::ios::ate) {
        need(bool(stream), "无法打开 GeoTIFF 文件");
        length = uint64_t(stream.tellg());
        auto hdr = readFile(0, 16);
        big = hdr[0] == 'M';
        need((big || hdr[0] == 'I') && hdr[0] == hdr[1], "请选择有效的 GeoTIFF");
        auto version = field<uint16_t>(hdr, 2);
        wide = version == 43;
        need(version == 42 || (wide && field<uint16_t>(hdr, 4) == 8 && field<uint16_t>(hdr, 6) == 0),
             "TIFF 版本无效");
        auto start = index(hdr, wide ? 8 : 4);
        int prefix = wide ? 8 : 2, entry = wide ? 20 : 12;
        auto head = readFile(start, prefix);
        uint64_t n = wide ? index(head, 0) : field<uint16_t>(head);
        need(n > 0 && n <= 4096, "TIFF 目录无效");
        auto directory = readFile(start + prefix, n * entry);
        std::map<int, std::vector<double>> tags;
        for (size_t off = 0; off < directory.size(); off += entry) {
            int tag = field<uint16_t>(directory, off), type = field<uint16_t>(directory, off + 2);
            switch (tag) {
            case 256:
            case 257:
            case 258:
            case 259:
            case 273:
            case 277:
            case 278:
            case 279:
            case 317:
            case 339:
            case 33550:
            case 33922:
            case 34735:
            case 34736:
            case 42113:
                break;
            default:
                continue;
            }
            size_t unit = type == 1 || type == 2     ? 1
                          : type == 3                ? 2
                          : type == 4                ? 4
                          : type == 12 || type == 16 ? 8
                                                     : 0;
            auto count = index(directory, off + 4);
            need(unit && count && count <= ((tag == 273 || tag == 279) ? 2000000 : 65536) && !tags.count(tag),
                 "高程文件包含无效的 TIFF 标签");
            size_t pos = off + (wide ? 12 : 8);
            auto data = count * unit > (wide ? 8 : 4)
                            ? readFile(index(directory, pos), count * unit)
                            : Bytes(directory.begin() + pos, directory.begin() + pos + count * unit);
            auto& list = tags[tag];
            if (tag == 42113 && type == 2) {
                try {
                    nodata = std::stod(Str(data.begin(), data.end()));
                } catch (...) {
                }
                continue;
            }
            for (size_t a = 0; a < data.size(); a += unit) {
                double v = type == 12   ? field<double>(data, a)
                           : type == 16 ? double(field<uint64_t>(data, a))
                           : type == 4  ? field<uint32_t>(data, a)
                           : type == 3  ? field<uint16_t>(data, a)
                                        : data[a];
                need(std::isfinite(v), "GeoTIFF 标签数值无效");
                list.push_back(v);
            }
        }
        auto scalar = [&](int tag, int fallback) {
            return tags[tag].empty() ? fallback : Ephemeris::integral(tags[tag][0], 2000000);
        };
        width = scalar(256, 0);
        height = scalar(257, 0);
        need(width > 0 && height > 0 && scalar(277, 1) == 1, "请选用单波段 GeoTIFF 高程文件");
        need(scalar(259, 1) == 1 && scalar(317, 1) == 1, "请使用未压缩的条带式 GeoTIFF");
        int bits = scalar(258, 8);
        format = scalar(339, 1);
        bytes = bits / 8;
        need(((format == 1 || format == 2) && (bits == 8 || bits == 16 || bits == 32)) ||
                 (format == 3 && (bits == 32 || bits == 64)),
             "高程像元格式无效");
        rows =
            tags[278].empty() ? height : Ephemeris::integral(std::min<double>(height, tags[278][0]), height);
        offsets = std::move(tags[273]);
        counts = std::move(tags[279]);
        need(rows > 0 && offsets.size() == size_t((height + rows - 1) / rows) &&
                 offsets.size() == counts.size(),
             "缺少高程条带");
        for (size_t i = 0; i < offsets.size(); i++) {
            auto minBytes = uint64_t(std::min(rows, height - int(i) * rows)) * bytes * width;
            need(offsets[i] >= 0 && offsets[i] <= length && counts[i] >= minBytes &&
                     counts[i] <= length - offsets[i],
                 "高程条带不完整");
        }
        auto& scale = tags[33550];
        auto& tie = tags[33922];
        need(scale.size() >= 2 && tie.size() >= 6, "GeoTIFF 缺少像元比例或地理参考点");
        sx = scale[0];
        sy = scale[1];
        west = tie[3] - tie[0] * sx;
        north = tie[4] + tie[1] * sy;
        auto& keys = tags[34735];
        auto& dbl = tags[34736];
        std::map<int, double> geo;
        for (size_t i = 4; i + 3 < keys.size(); i += 4) {
            if (keys[i + 2] != 1)
                continue;
            int key = Ephemeris::integral(keys[i], 65535);
            if (keys[i + 1] == 0)
                geo[key] = keys[i + 3];
            if (keys[i + 1] == 34736 && keys[i + 3] >= 0 && keys[i + 3] < dbl.size())
                geo[key] = dbl[size_t(keys[i + 3])];
        }
        if (geo[1024] == 1 || (geo[1024] != 2 && (width * sx > 720 || fabs(west) > 720))) {
            double r = geo.count(2057) ? geo[2057] : radii[k] * 1000;
            need(r > 0, "投影半径无效");
            sx /= r * DEG;
            sy /= r * DEG;
            west = west / (r * DEG) + geo[3088];
            north = north / (r * DEG) + geo[3089];
        }
        need(std::isfinite(west) && fabs(north - 90) <= .1 && fabs(width * sx - 360) <= .1 &&
                 fabs(height * sy - 180) <= .1,
             "高程需为北向上、东经为正的全球等距圆柱 GeoTIFF，像元值单位为米");
        // Keep the exact projected edge. A nominal -180° may be just west of it,
        // and adding 360° would change which sample wins a half-pixel tie.
        need(fabs(west) <= 720, "高程西边界无效");
        pitch = round(sx * DEG * radii[k] * 10000) / 10;
    }
    double value(const Bytes& data, int col) const {
        size_t p = size_t(col) * bytes;
        if (format == 3)
            return bytes == 4 ? field<float>(data, p) : field<double>(data, p);
        if (format == 2) {
            if (bytes == 1)
                return field<int8_t>(data, p);
            if (bytes == 2)
                return field<int16_t>(data, p);
            return field<int32_t>(data, p);
        }
        if (bytes == 1)
            return data[p];
        if (bytes == 2)
            return field<uint16_t>(data, p);
        return field<uint32_t>(data, p);
    }
    Image sample(int w) {
        Image img;
        img.resize(w, w / 2);
        std::vector<int> cols(w);
        for (int i = 0; i < w; i++) {
            int x = int(std::nearbyint((-180 + (i + .5) * 360 / w - west) / sx - .5));
            cols[i] = (x % width + width) % width;
        }
        int previous = -1, measured = 0;
        for (int j = 0; j < img.h; j++) {
            int y = int(std::nearbyint((north - (90 - (j + .5) * 180 / img.h)) / sy - .5));
            if (y < 0 || y >= height)
                continue;
            if (y == previous) {
                memcpy(img.at(0, j), img.at(0, j - 1), 4 * w);
                continue;
            }
            auto row =
                readFile(uint64_t(offsets[y / rows]) + uint64_t(y % rows) * width * bytes, width * bytes);
            previous = y;
            for (int i = 0; i < w; i++) {
                double f = value(row, cols[i]);
                if (!(f >= -32767 && f <= 32767) || f == nodata)
                    continue;
                measured++;
                int v = 32768 + int(std::nearbyint(f));
                auto p = img.at(i, j);
                p[2] = u8(v >> 8);
                p[1] = u8(v);
                p[3] = 255;
            }
        }
        need(measured > 0, "高程文件在显示栅格上没有可用的米制高程样本");
        return img;
    }
};
} // namespace planet
