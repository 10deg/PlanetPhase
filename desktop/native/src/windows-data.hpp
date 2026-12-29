#pragma once
namespace planet {
static Bytes nativeResource(WORD id) {
    auto module = GetModuleHandleW(nullptr);
    auto handle = FindResourceW(module, MAKEINTRESOURCEW(id), RT_RCDATA);
    need(handle != nullptr, "缺少内置资源");
    auto size = SizeofResource(module, handle);
    auto data = LoadResource(module, handle);
    auto first = data ? static_cast<const u8*>(LockResource(data)) : nullptr;
    need(first && size, "内置资源读取失败");
    return Bytes(first, first + size);
}
Bytes bundled(const Str& name) {
    static const auto ids = JSON::parse(nativeResource(100)).get<std::map<Str, WORD>>();
    return nativeResource(ids.at(name));
}
static void check(HRESULT hr) {
    need(SUCCEEDED(hr), "Windows graphics operation failed");
}
static std::wstring wide(const Str& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
    std::wstring v(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, v.data(), n);
    if (n)
        v.pop_back();
    return v;
}
static Str utf8(const wchar_t* w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
    Str s(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
    if (n)
        s.pop_back();
    return s;
}
Str sha256(const Bytes& data) {
    BCRYPT_ALG_HANDLE h = nullptr;
    need(BCryptOpenAlgorithmProvider(&h, BCRYPT_SHA256_ALGORITHM, nullptr, 0) >= 0, "SHA-256");
    UCHAR bytes[32];
    auto result = BCryptHash(h, nullptr, 0, const_cast<PUCHAR>(data.data()), ULONG(data.size()), bytes, 32);
    BCryptCloseAlgorithmProvider(h, 0);
    need(result >= 0, "SHA-256");
    Str out;
    for (auto c : bytes)
        out += fmt("%02x", unsigned(c));
    return out;
}
fs::path temporaryDB(const Bytes& data) {
    wchar_t folder[MAX_PATH + 1]{}, file[MAX_PATH + 1]{};
    DWORD n = GetTempPathW(MAX_PATH, folder);
    need(n && n < MAX_PATH && GetTempFileNameW(folder, L"PPM", 0, file), "Temporary storage");
    std::ofstream stream(fs::path(file), std::ios::binary);
    stream.write(reinterpret_cast<const char*>(data.data()), data.size());
    stream.close();
    if (!stream) {
        DeleteFileW(file);
        throw std::runtime_error("Temporary storage");
    }
    return file;
}
fs::path profileFile() {
    PWSTR path = nullptr;
    check(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &path));
    fs::path folder = path;
    CoTaskMemFree(path);
    return folder / L"PlanetPhase" / L"desktop" / L"sources.json";
}
Image decodeImage(const Bytes& raw, bool) {
    ComPtr<IWICImagingFactory> codec;
    check(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&codec)));
    ComPtr<IWICStream> stream;
    check(codec->CreateStream(&stream));
    check(stream->InitializeFromMemory(const_cast<BYTE*>(raw.data()), DWORD(raw.size())));
    ComPtr<IWICBitmapDecoder> dec;
    check(codec->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnDemand, &dec));
    ComPtr<IWICBitmapFrameDecode> first;
    check(dec->GetFrame(0, &first));
    ComPtr<IWICFormatConverter> pixels;
    check(codec->CreateFormatConverter(&pixels));
    check(pixels->Initialize(first.Get(), GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, nullptr, 0,
                             WICBitmapPaletteTypeCustom));
    UINT w, h;
    check(pixels->GetSize(&w, &h));
    Image out;
    out.resize(w, h);
    check(pixels->CopyPixels(nullptr, w * 4, UINT(out.pixels.size()), out.pixels.data()));
    return out;
}
} // namespace planet
