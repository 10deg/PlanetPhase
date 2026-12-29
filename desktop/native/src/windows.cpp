#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define UNICODE
#define _UNICODE
#define _WIN32_WINNT 0x0A00
#include <Windows.h>
#include <shellapi.h>
#include <commdlg.h>
#include <wincodec.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <bcrypt.h>
#include <wrl.h>
#include <WebView2.h>
#include <mutex>
#include <condition_variable>
#include <thread>
#include <deque>
#include "service.hpp"
using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
#include "windows-data.hpp"
namespace planet {
using L = std::wstring;
static constexpr auto origin = L"https://atlas.localhost/";
std::unique_ptr<Service> service;
ComPtr<ICoreWebView2Environment> env;
ComPtr<ICoreWebView2Controller> controller;
ComPtr<ICoreWebView2> web;
HWND shell;
bool smoke;
void error(const wchar_t* s) {
    if (!smoke)
        MessageBoxW(shell, s, L"PlanetPhase", MB_ICONERROR);
    PostQuitMessage(1);
}
using Job = std::function<Reply()>;
static Reply desktop(ICoreWebView2WebResourceRequest* request, const Str& path, Job& job) {
    ComPtr<ICoreWebView2HttpRequestHeaders> headers;
    check(request->get_Headers(&headers));
    BOOL ok = FALSE;
    check(headers->Contains(L"X-PlanetPhase", &ok));
    if (!ok)
        return failure("无效请求", 403);
    LPWSTR token = nullptr;
    check(headers->GetHeader(L"X-PlanetPhase", &token));
    bool allowed = token && wcscmp(token, L"1") == 0;
    CoTaskMemFree(token);
    if (!allowed)
        return failure("无效请求", 403);
    bool png = path == "/_desktop/png" || path.rfind("/_desktop/png?", 0) == 0;
    bool source = path == "/_desktop/source";
    need(source || png || path == "/_desktop/tags", "未知操作");
    BOOL hasOrigin = FALSE;
    check(headers->Contains(L"Origin", &hasOrigin));
    if (hasOrigin) {
        LPWSTR sender = nullptr;
        check(headers->GetHeader(L"Origin", &sender));
        bool local = sender && wcscmp(sender, L"https://atlas.localhost") == 0;
        CoTaskMemFree(sender);
        if (!local)
            return failure("无效请求", 403);
    }
    ComPtr<IStream> data;
    check(request->get_Content(&data));
    need(data != nullptr, "空文件");
    data->Seek(LARGE_INTEGER{}, STREAM_SEEK_SET, nullptr);
    Bytes buf;
    uint8_t block[32768];
    for (;;) {
        ULONG n = 0;
        check(data->Read(block, sizeof block, &n));
        if (!n)
            break;
        need(buf.size() + n <= exportLimit(png), "文件过大");
        buf.insert(buf.end(), block, block + n);
    }
    if (source) {
        Selection action(buf);
        if (smoke)
            return response(JSON{{"canceled", true}}.dump());
        fs::path file;
        if (!action.reset()) {
            std::vector<wchar_t> pathBuffer(32768);
            auto title = wide(action.title());
            OPENFILENAMEW picker{};
            picker.lStructSize = sizeof(picker);
            picker.hwndOwner = shell;
            picker.lpstrTitle = title.c_str();
            auto data = dataDirectory();
            std::error_code ec;
            if (fs::is_directory(data, ec))
                picker.lpstrInitialDir = data.c_str();
            picker.lpstrFile = pathBuffer.data();
            picker.nMaxFile = DWORD(pathBuffer.size());
            picker.lpstrFilter = action.dem()   ? L"GeoTIFF\0*.tif;*.tiff\0\0"
                                 : action.spk() ? L"JPL SPK\0*.bsp\0\0"
                                                : L"PlanetPhase ZIP\0*.zip\0\0";
            picker.Flags = OFN_NOCHANGEDIR | OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST | OFN_EXPLORER;
            if (!GetOpenFileNameW(&picker))
                return response(JSON{{"canceled", true}}.dump());
            file = pathBuffer.data();
        }
        job = [action, file] { return response(service->change(action, file).dump()); };
        return {};
    }
    L filename = wide(exportName(png, path.substr(path.find('?') + 1), buf));
    if (smoke)
        return response("{\"canceled\":true}");
    wchar_t file[MAX_PATH]{};
    wcscpy_s(file, filename.c_str());
    OPENFILENAMEW save{};
    save.lStructSize = sizeof(save);
    save.hwndOwner = shell;
    save.lpstrFile = file;
    save.nMaxFile = MAX_PATH;
    save.lpstrTitle = png ? L"导出地图 PNG" : L"导出地貌标签";
    save.lpstrDefExt = png ? L"png" : L"json";
    save.lpstrFilter = png ? L"PNG\0*.png\0\0" : L"JSON\0*.json\0\0";
    save.Flags = OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR;
    if (!GetSaveFileNameW(&save))
        return response("{\"canceled\":true}");
    auto dest = fs::path(file);
    auto tmp = dest.parent_path() / (assetID() + ".tmp");
    try {
        saveFile(tmp, buf);
        replaceFile(tmp, dest);
    } catch (...) {
        std::error_code ec;
        fs::remove(tmp, ec);
        throw;
    }
    return response("{}");
}
struct Text {
    LPWSTR s = nullptr;
    ~Text() { CoTaskMemFree(s); }
    L value() const { return s ? s : L""; }
};
// WebView2 COM objects stay on the UI thread. Only plain data crosses the queue.
static constexpr UINT receiveRequest = WM_APP + 40, receiveResult = WM_APP + 41;
struct Pending {
    ComPtr<ICoreWebView2WebResourceRequestedEventArgs> event;
    ComPtr<ICoreWebView2Deferral> token;
};
std::map<uint64_t, Pending> requests;
uint64_t nextRequest = 0;
class DataWorker {
    std::mutex lock;
    std::condition_variable ready;
    std::deque<std::pair<uint64_t, Job>> work;
    std::map<uint64_t, Reply> output;
    bool stop = false;
    std::thread thread;

  public:
    DataWorker()
        : thread([this] {
              CoInitializeEx(nullptr, COINIT_MULTITHREADED);
              for (;;) {
                  std::unique_lock<std::mutex> g(lock);
                  ready.wait(g, [this] { return stop || !work.empty(); });
                  if (stop)
                      break;
                  auto item = std::move(work.front());
                  work.pop_front();
                  g.unlock();
                  Reply r;
                  try {
                      r = item.second();
                  } catch (const std::exception& e) {
                      r = failure(e.what());
                  }
                  g.lock();
                  output.emplace(item.first, std::move(r));
                  g.unlock();
                  PostMessageW(shell, receiveResult, WPARAM(item.first), 0);
              }
              CoUninitialize();
          }) {}
    ~DataWorker() {
        {
            std::lock_guard<std::mutex> g(lock);
            stop = true;
        }
        ready.notify_one();
        thread.join();
    }
    void queue(uint64_t id, Job job) {
        {
            std::lock_guard<std::mutex> g(lock);
            work.emplace_back(id, std::move(job));
        }
        ready.notify_one();
    }
    bool take(uint64_t id, Reply& reply) {
        std::lock_guard<std::mutex> g(lock);
        auto it = output.find(id);
        if (it == output.end())
            return false;
        reply = std::move(it->second);
        output.erase(it);
        return true;
    }
};
std::unique_ptr<DataWorker> worker;
HRESULT serve(ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* evt) {
    Pending p;
    p.event = evt;
    HRESULT hr = evt->GetDeferral(&p.token);
    if (FAILED(hr))
        return hr;
    uint64_t id = ++nextRequest;
    requests.emplace(id, std::move(p));
    if (!PostMessageW(shell, receiveRequest, WPARAM(id), 0)) {
        requests.at(id).token->Complete();
        requests.erase(id);
        return E_FAIL;
    }
    return S_OK;
}
HRESULT respond(ICoreWebView2WebResourceRequestedEventArgs* evt, const Reply& r) {
    L h =
        L"Content-Type: " + wide(r.mime) + L"\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff";
    if (r.mime.rfind("text/html", 0) == 0)
        h += L"\r\nContent-Security-Policy: " + wide(policy);
    ComPtr<IStream> stream;
    stream.Attach(SHCreateMemStream(r.data.data(), UINT(r.data.size())));
    ComPtr<ICoreWebView2WebResourceResponse> reply;
    auto hr = env->CreateWebResourceResponse(stream.Get(), r.status, r.status == 200 ? L"OK" : L"Error",
                                             h.c_str(), &reply);
    return FAILED(hr) ? hr : evt->put_Response(reply.Get());
}
void process(uint64_t id, bool finish) {
    auto it = requests.find(id);
    if (it == requests.end())
        return;
    auto p = it->second;
    Reply r;
    try {
        if (finish) {
            if (!worker->take(id, r))
                return;
        } else {
            ComPtr<ICoreWebView2WebResourceRequest> req;
            check(p.event->get_Request(&req));
            Text uri, method;
            check(req->get_Uri(&uri.s));
            check(req->get_Method(&method.s));
            if (uri.value().rfind(origin, 0) != 0)
                r = failure("仅允许本地资源", 403);
            else {
                Str path = utf8(uri.s + wcslen(origin) - 1);
                Job job;
                if (method.value() == L"POST")
                    r = desktop(req.Get(), path, job);
                else if (method.value() == L"GET" || method.value() == L"HEAD") {
                    bool head = method.value() == L"HEAD";
                    job = [path, head] {
                        auto res = service->get(path);
                        if (head)
                            res.data.clear();
                        return res;
                    };
                } else
                    r = failure("请求方法无效", 405);
                if (job) {
                    worker->queue(id, std::move(job));
                    return;
                }
            }
        }
    } catch (const std::exception& e) {
        r = failure(e.what());
    }
    requests.erase(id);
    respond(p.event.Get(), r);
    p.token->Complete();
}
void fit() {
    if (controller) {
        RECT rect;
        GetClientRect(shell, &rect);
        controller->put_Bounds(rect);
    }
}
HRESULT created(HRESULT result, ICoreWebView2Controller* c) {
    try {
        check(result);
        need(c, "WebView2 Controller");
        controller = c;
        check(controller->get_CoreWebView2(&web));
        ComPtr<ICoreWebView2Settings> settings;
        check(web->get_Settings(&settings));
        settings->put_AreDevToolsEnabled(FALSE);
        settings->put_AreDefaultContextMenusEnabled(FALSE);
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_IsZoomControlEnabled(FALSE);
        EventRegistrationToken token;
        check(web->AddWebResourceRequestedFilter(L"*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL));
        check(web->add_WebResourceRequested(
            Callback<ICoreWebView2WebResourceRequestedEventHandler>(
                [](ICoreWebView2* w, ICoreWebView2WebResourceRequestedEventArgs* a) -> HRESULT {
                    return serve(w, a);
                })
                .Get(),
            &token));
        check(web->add_NavigationStarting(
            Callback<ICoreWebView2NavigationStartingEventHandler>(
                [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* a) -> HRESULT {
                    Text u;
                    a->get_Uri(&u.s);
                    return a->put_Cancel(u.value().rfind(origin, 0) != 0);
                })
                .Get(),
            &token));
        check(web->add_NewWindowRequested(
            Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* a) -> HRESULT {
                    Text u;
                    a->get_Uri(&u.s);
                    BOOL user = FALSE;
                    a->get_IsUserInitiated(&user);
                    if (user && u.value() == L"https://github.com/10deg/PlanetPhase")
                        ShellExecuteW(shell, L"open", u.s, nullptr, nullptr, SW_SHOWNORMAL);
                    return a->put_Handled(TRUE);
                })
                .Get(),
            &token));
        if (smoke)
            SetTimer(shell, 1, 500, nullptr);
        fit();
        check(web->Navigate((L(origin) + L"preview").c_str()));
    } catch (const std::exception& e) {
        error(wide(e.what()).c_str());
    }
    return S_OK;
}
HRESULT ready(HRESULT result, ICoreWebView2Environment* instance) {
    if (FAILED(result) || !instance) {
        error(L"需要 Microsoft Edge WebView2 Runtime");
        return S_OK;
    }
    env = instance;
    auto hr = env->CreateCoreWebView2Controller(
        shell, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                   [](HRESULT hr, ICoreWebView2Controller* c) -> HRESULT { return created(hr, c); })
                   .Get());
    if (FAILED(hr))
        error(L"无法创建 WebView2 窗口");
    return S_OK;
}
LRESULT CALLBACK procedure(HWND h, UINT msg, WPARAM w, LPARAM l) {
    if (msg == receiveRequest || msg == receiveResult) {
        process(w, msg == receiveResult);
        return 0;
    }
    if (msg == WM_DPICHANGED) {
        auto r = reinterpret_cast<RECT*>(l);
        SetWindowPos(h, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top,
                     SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    if (msg == WM_SIZE) {
        fit();
        return 0;
    }
    if (msg == WM_DESTROY) {
        PostQuitMessage(0);
        return 0;
    }
    if (msg == WM_GETMINMAXINFO) {
        UINT dpi = GetDpiForWindow(h);
        RECT r{0, 0, MulDiv(640, dpi, 96), MulDiv(520, dpi, 96)};
        AdjustWindowRectExForDpi(&r, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);
        reinterpret_cast<MINMAXINFO*>(l)->ptMinTrackSize = {r.right - r.left, r.bottom - r.top};
        return 0;
    }
    if (msg == WM_TIMER && smoke) {
        if (w == 2) {
            PostQuitMessage(1);
            return 0;
        }
        if (web)
            web->ExecuteScript(
                L"!!window.planetsDesktop&&document.querySelectorAll('.phase-card:not([aria-busy]) "
                L".phase-map[href]').length>=3",
                Callback<ICoreWebView2ExecuteScriptCompletedHandler>([](HRESULT, LPCWSTR r) -> HRESULT {
                    if (r && !wcscmp(r, L"true"))
                        PostQuitMessage(0);
                    return S_OK;
                }).Get());
        return 0;
    }
    return DefWindowProcW(h, msg, w, l);
}
} // namespace planet
int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR args, int show) {
    using namespace planet;
    smoke = wcscmp(args, L"--smoke-test") == 0;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    int result = 1;
    try {
        wchar_t name[32768]{};
        GetModuleFileNameW(nullptr, name, 32768);
        fs::current_path(fs::path(name).parent_path());
        service = std::make_unique<Service>(smoke ? fs::path{} : profileFile().parent_path());
        WNDCLASSW wc{};
        wc.hInstance = instance;
        wc.lpszClassName = L"PlanetPhaseDesktop";
        wc.lpfnWndProc = procedure;
        wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
        wc.hIcon = LoadIcon(instance, MAKEINTRESOURCE(1));
        RegisterClassW(&wc);
        RECT area{};
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &area, 0);
        UINT dpi = GetDpiForSystem();
        double scale = dpi / 96.;
        RECT client{0, 0, LONG(std::clamp(.94 * GetSystemMetrics(SM_CXSCREEN) / scale, 640., 1920.) * scale),
                    LONG(std::clamp(.90 * GetSystemMetrics(SM_CYSCREEN) / scale, 520., 1200.) * scale)};
        AdjustWindowRectExForDpi(&client, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);
        int width = std::min(client.right - client.left, area.right - area.left),
            height = std::min(client.bottom - client.top, area.bottom - area.top);
        shell = CreateWindowW(wc.lpszClassName, L"PlanetPhase · 行星地图", WS_OVERLAPPEDWINDOW,
                              (area.right + area.left - width) / 2, (area.bottom + area.top - height) / 2,
                              width, height, nullptr, nullptr, instance, nullptr);
        need(shell, "创建窗口失败");
        worker = std::make_unique<DataWorker>();
        auto profile = profileFile().parent_path().parent_path() / (smoke ? L"UI-Test" : L"WebView");
        fs::create_directories(profile);
        auto hr = CreateCoreWebView2EnvironmentWithOptions(
            nullptr, profile.c_str(), nullptr,
            Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
                [](HRESULT status, ICoreWebView2Environment* e) -> HRESULT { return ready(status, e); })
                .Get());
        if (FAILED(hr))
            throw std::runtime_error("请先安装 Microsoft Edge WebView2 Runtime");
        if (!smoke)
            ShowWindow(shell, show);
        else
            SetTimer(shell, 2, 30000, nullptr);
        MSG msg{};
        while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        result = int(msg.wParam);
    } catch (const std::exception& e) {
        error(wide(e.what()).c_str());
    }
    worker.reset();
    for (auto& x : requests)
        x.second.token->Complete();
    requests.clear();
    if (controller)
        controller->Close();
    web.Reset();
    controller.Reset();
    env.Reset();
    service.reset();
    CoUninitialize();
    return result;
}
