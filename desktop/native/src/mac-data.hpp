#pragma once
namespace planet {
Bytes bundled(const Str& name) {
#ifdef INTERFACE_TEST
    // The test host runs from the build directory against a staged release.
    return load(fs::current_path() / "PlanetPhase.app/Contents/Resources" / name);
#else
    static const fs::path resources = NSBundle.mainBundle.resourceURL.fileSystemRepresentation;
    return load(resources / name);
#endif
}
Str sha256(const Bytes& data) {
    u8 digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.data(), CC_LONG(data.size()), digest);
    Str out;
    for (u8 b : digest)
        out += fmt("%02x", unsigned(b));
    return out;
}
fs::path temporaryDB(const Bytes& data) {
    auto name = (fs::temp_directory_path() / "planetphase-XXXXXX").string();
    int fd = mkstemp(name.data());
    need(fd >= 0, "Temporary storage");
    auto bytes = write(fd, data.data(), data.size());
    close(fd);
    if (bytes != ssize_t(data.size())) {
        unlink(name.c_str());
        throw std::runtime_error("Temporary storage");
    }
    return name;
}
fs::path profileFile() {
    return fs::path(NSHomeDirectory().fileSystemRepresentation) /
           "Library/Application Support/PlanetPhase/desktop/sources.json";
}
constexpr auto pixelsFormat = kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little;
Image decodeImage(const Bytes& data, bool raw) {
    NSData* source = [NSData dataWithBytesNoCopy:(void*)data.data() length:data.size() freeWhenDone:NO];
    CGImageSourceRef container = CGImageSourceCreateWithData((__bridge CFDataRef)source, nullptr);
    need(container, "image");
    CGImageRef image = CGImageSourceCreateImageAtIndex(container, 0, nullptr);
    CFRelease(container);
    need(image, "image frame");
    Image result;
    result.resize(int(CGImageGetWidth(image)), int(CGImageGetHeight(image)));
    auto space =
        raw ? CGColorSpaceRetain(CGImageGetColorSpace(image)) : CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c =
        CGBitmapContextCreate(result.pixels.data(), result.w, result.h, 8, 4 * result.w, space, pixelsFormat);
    CGColorSpaceRelease(space);
    need(c, "image context");
    CGContextDrawImage(c, CGRectMake(0, 0, result.w, result.h), image);
    CGContextRelease(c);
    CGImageRelease(image);
    return result;
}
} // namespace planet
