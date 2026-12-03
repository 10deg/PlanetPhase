#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod runtime;
mod worker;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, error::Error, fs, io, path::PathBuf, time::Duration};
use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    webview::NewWindowResponse,
    App, AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder,
};
use worker::Worker;

const PRODUCT: &str = "PlanetPhase";
const PORTABLE_PACKAGE: &str = "PlanetPhase-offline-data.zip";
const WIN_ORIGIN: &str = "https://atlas.localhost";
const LOCAL_ORIGIN: &str = "atlas://localhost";
const DOCUMENT_POLICY: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const ASSET_TIMEOUT: Duration = Duration::from_secs(180);
const IMPORT_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Deserialize)]
struct Resource {
    status: u16,
    media_type: String,
    cache_control: String,
    body: String,
}

#[derive(Deserialize)]
struct Selection {
    operation: String,
    planet: String,
}

#[derive(Deserialize)]
struct TestReport {
    ok: bool,
    message: String,
}

struct SmokeTest {
    report: PathBuf,
}

fn main() {
    let smoke = env::args_os().any(|arg| arg == "--smoke-test");
    if let Err(error) = run(smoke) {
        let message = error.to_string();
        if smoke {
            if let Some(report) = env::var_os("PLANETS_TEST_REPORT") {
                let _ = fs::write(report, &message);
            }
        } else {
            rfd::MessageDialog::new()
                .set_title("无法启动 PlanetPhase")
                .set_description(message)
                .set_level(rfd::MessageLevel::Error)
                .show();
        }
        std::process::exit(1);
    }
}

fn run(smoke: bool) -> Result<(), Box<dyn Error>> {
    check_webview()?;
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = if smoke {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
    };
    let app = builder
        .register_asynchronous_uri_scheme_protocol("atlas", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let test = if request.uri().path() == "/_desktop/smoke"
                    && request.method() == Method::POST
                    && from_atlas(&request)
                {
                    app.try_state::<SmokeTest>().and_then(|state| {
                        let report: TestReport = serde_json::from_slice(request.body()).ok()?;
                        Some(
                            if fs::write(&state.report, report.message.as_bytes()).is_ok()
                                && report.ok
                            {
                                0
                            } else {
                                1
                            },
                        )
                    })
                } else {
                    None
                };
                if let Some(exit) = test {
                    responder.respond(json_response(StatusCode::OK, json!({})));
                    app.exit(exit);
                    return;
                }
                responder.respond(serve(&app, request).await);
            });
        })
        .setup(move |app| setup(app, smoke))
        .build(tauri::generate_context!())?;
    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(worker) = app.try_state::<Worker>() {
                worker.stop();
            }
        }
    });
    Ok(())
}

fn check_webview() -> io::Result<()> {
    #[cfg(windows)]
    {
        let supported = tauri::webview_version()
            .ok()
            .and_then(|version| version.split('.').next()?.parse::<u32>().ok())
            .is_some_and(|major| major >= 110);
        if !supported {
            return Err(io::Error::other(
                "需要 Microsoft Edge WebView2 Evergreen Runtime 110 或更新版本。请安装或更新 WebView2 后重新打开 PlanetPhase。离线电脑可使用微软的 WebView2 Evergreen Standalone Installer。",
            ));
        }
    }
    Ok(())
}

fn setup(app: &mut App, smoke: bool) -> Result<(), Box<dyn Error>> {
    let exe = env::current_exe()?;
    let install = exe
        .parent()
        .ok_or_else(|| io::Error::other("无法定位程序目录"))?;
    let resources = install.join("resources");
    let profile = if smoke {
        PathBuf::from(
            env::var_os("PLANETS_DEV_USER_DATA")
                .ok_or_else(|| io::Error::other("缺少自检数据目录"))?,
        )
    } else {
        app.path().data_dir()?.join(PRODUCT).join("datasets")
    };
    let runtime_dir = if smoke {
        profile.join("runtime")
    } else {
        app.path().local_data_dir()?.join(PRODUCT).join("runtime")
    };
    let python = runtime::python(&exe, &runtime_dir)?;
    app.manage(Worker::start(
        &python,
        &resources.join("app/desktop/worker.py"),
        &resources.join("offline"),
        &profile,
        &install.join(PORTABLE_PACKAGE),
    )?);
    let mut size = app.primary_monitor()?.map_or((1280.0, 800.0), |monitor| {
        let logical = monitor.size().to_logical::<f64>(monitor.scale_factor());
        (
            (logical.width * 0.94).clamp(640.0, 1920.0),
            (logical.height * 0.90).clamp(520.0, 1200.0),
        )
    });
    let mut script = include_str!("bridge.js").to_owned();
    if smoke {
        let report = env::var_os("PLANETS_TEST_REPORT")
            .ok_or_else(|| io::Error::other("缺少自检报告路径"))?;
        app.manage(SmokeTest {
            report: report.into(),
        });
        let level = env::var("PLANETS_TEST_DATA_LEVEL").unwrap_or_else(|_| "base".into());
        if let Ok(width) = env::var("PLANETS_TEST_VIEWPORT") {
            if let Some((w, h)) = width.split_once('x') {
                size = (w.parse()?, h.parse()?);
            }
        }
        script.push_str(include_str!("smoke.js"));
        script.push_str(&format!(
            "verifyPlanetPhase({});",
            serde_json::to_string(&level)?
        ));
    }
    WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::CustomProtocol(format!("{LOCAL_ORIGIN}/").parse()?),
    )
    .title("PlanetPhase · 行星地图")
    .inner_size(size.0, size.1)
    .min_inner_size(640.0, 520.0)
    .center()
    .use_https_scheme(true)
    .devtools(false)
    .on_navigation(in_atlas)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .initialization_script(script)
    .build()?;
    Ok(())
}

fn in_atlas(url: &Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("atlas", Some("localhost")) | ("https", Some("atlas.localhost"))
    ) && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

fn from_atlas(request: &Request<Vec<u8>>) -> bool {
    request
        .headers()
        .get("x-planetphase")
        .is_some_and(|value| value == "1")
        && request
            .headers()
            .get(header::ORIGIN)
            .map_or(true, |value| value == WIN_ORIGIN || value == LOCAL_ORIGIN)
}

async fn serve(app: &AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let method = request.method();
    if method == Method::POST && from_atlas(&request) {
        match request.uri().path() {
            "/_desktop/source" => {
                return user_response(change_source(app, request.body()).await);
            }
            "/_desktop/png" => {
                return user_response(save_png(app, request).await);
            }
            _ => {}
        }
    }
    if method != Method::GET && method != Method::HEAD {
        return json_response(
            StatusCode::METHOD_NOT_ALLOWED,
            json!({"error": "不支持此操作"}),
        );
    }
    let target = request
        .uri()
        .path_and_query()
        .map_or("/", |url| url.as_str());
    let worker = app.state::<Worker>();
    match get_resource(&worker, target, method == Method::HEAD).await {
        Ok(response) => response,
        Err(error) => json_response(StatusCode::SERVICE_UNAVAILABLE, json!({"error": error})),
    }
}

async fn get_resource(
    worker: &Worker,
    target: &str,
    head: bool,
) -> Result<Response<Vec<u8>>, String> {
    let request = json!({"op": "get", "target": target});
    let resource: Resource = serde_json::from_value(worker.request(request, ASSET_TIMEOUT).await?)
        .map_err(|error| error.to_string())?;
    let body = if head {
        Vec::new()
    } else {
        STANDARD
            .decode(resource.body)
            .map_err(|error| error.to_string())?
    };
    Response::builder()
        .status(resource.status)
        .header(header::CONTENT_TYPE, resource.media_type)
        .header(header::CACHE_CONTROL, resource.cache_control)
        .header(header::CONTENT_SECURITY_POLICY, DOCUMENT_POLICY)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(body)
        .map_err(|error| error.to_string())
}

fn user_response(result: Result<Value, String>) -> Response<Vec<u8>> {
    match result {
        Ok(value) => json_response(StatusCode::OK, value),
        Err(error) => json_response(StatusCode::BAD_REQUEST, json!({"error": error})),
    }
}

fn json_response(status: StatusCode, value: Value) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(value.to_string().into_bytes())
        .expect("valid JSON response headers")
}

async fn change_source(app: &AppHandle, body: &[u8]) -> Result<Value, String> {
    let selection: Selection = serde_json::from_slice(body).map_err(|_| "无效的数据操作")?;
    let planet_name = match selection.planet.as_str() {
        "mercury" => "水星",
        "venus" => "金星",
        "mars" => "火星",
        _ => return Err("无效的行星".into()),
    };
    let mut command = json!({"op": selection.operation, "planet": selection.planet});
    let (title, label, extensions): (_, _, &[_]) = match selection.operation.as_str() {
        "import-dem" => (
            format!("导入{planet_name}全球高程"),
            "GeoTIFF",
            &["tif", "tiff"],
        ),
        "import-spk" => ("导入 JPL 行星星历".into(), "JPL SPK", &["bsp"]),
        "import-offline" => (
            "选择 PlanetPhase 离线数据包".into(),
            "PlanetPhase 离线数据包",
            &["zip"],
        ),
        "reset-dem" | "reset-spk" => {
            return app.state::<Worker>().request(command, IMPORT_TIMEOUT).await;
        }
        _ => return Err("无效的数据操作".into()),
    };
    let window = app.get_webview_window("main").ok_or("桌面窗口已关闭")?;
    let file = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_parent(&window)
            .set_title(title)
            .add_filter(label, extensions)
            .pick_file()
    })
    .await
    .map_err(|error| error.to_string())?;
    let Some(file) = file else {
        return Ok(json!({"canceled": true}));
    };
    command["file"] = json!(file);
    app.state::<Worker>().request(command, IMPORT_TIMEOUT).await
}

async fn save_png(app: &AppHandle, request: Request<Vec<u8>>) -> Result<Value, String> {
    let filename = request
        .uri()
        .query()
        .filter(|name| {
            name.len() <= 80
                && name.ends_with(".png")
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        })
        .unwrap_or("planet-map.png")
        .to_owned();
    let image = request.into_body();
    if image.len() > 64 * 1024 * 1024 || !image.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("无法保存无效或过大的 PNG".into());
    }
    let window = app.get_webview_window("main").ok_or("桌面窗口已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title("导出地图 PNG")
            .set_file_name(filename)
            .add_filter("PNG", &["png"])
            .save_file();
        if let Some(file) = file {
            fs::write(file, image).map_err(|error| error.to_string())?;
            Ok(json!({}))
        } else {
            Ok(json!({"canceled": true}))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}
