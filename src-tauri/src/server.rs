use crate::growth::{GrowthActionPayload, GrowthSnapshot};
use crate::models::{HookPayload, PetEventEnvelope, QueueSnapshot};
use axum::{
    extract::{Path as AxumPath, State},
    http::{header, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::sync::Arc;

pub trait ServerCallbacks: Send + Sync + 'static {
    fn on_hook(&self, payload: HookPayload) -> PetEventEnvelope;
    fn on_pop(&self, task_id: Option<String>) -> Option<PetEventEnvelope>;
    fn get_snapshot(&self) -> QueueSnapshot;
    fn get_growth(&self) -> GrowthSnapshot;
    fn on_growth_action(&self, payload: GrowthActionPayload) -> GrowthSnapshot;
}

pub fn build_router(cb: Arc<dyn ServerCallbacks>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/state", get(get_state))
        .route("/api/growth", get(get_growth).post(post_growth))
        .route("/api/hook", post(post_hook))
        .route("/api/pop", post(post_pop))
        .route("/api/skins/:skin_id/:file_name", get(get_skin_asset))
        .route("/api/agents/:agent_id/:file_name", get(get_agent_asset))
        .route("/api/taiko/:folder/:file_name", get(get_taiko_asset))
        .with_state(cb)
}

async fn health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "app": "dario-desktop-pet",
        "version": env!("CARGO_PKG_VERSION"),
        "accessibilityTrusted": crate::focus::is_accessibility_trusted()
    }))
}

async fn get_state(State(cb): State<Arc<dyn ServerCallbacks>>) -> Json<QueueSnapshot> {
    Json(cb.get_snapshot())
}

async fn get_growth(State(cb): State<Arc<dyn ServerCallbacks>>) -> Json<GrowthSnapshot> {
    Json(cb.get_growth())
}

async fn post_growth(
    State(cb): State<Arc<dyn ServerCallbacks>>,
    Json(payload): Json<GrowthActionPayload>,
) -> Json<GrowthSnapshot> {
    Json(cb.on_growth_action(payload))
}

async fn post_hook(
    State(cb): State<Arc<dyn ServerCallbacks>>,
    Json(payload): Json<HookPayload>,
) -> Json<PetEventEnvelope> {
    Json(cb.on_hook(payload))
}

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PopBody {
    task_id: Option<String>,
}

async fn post_pop(
    State(cb): State<Arc<dyn ServerCallbacks>>,
    body: Option<Json<PopBody>>,
) -> Json<Value> {
    let tid = body.and_then(|b| b.0.task_id);
    match cb.on_pop(tid) {
        Some(env) => Json(serde_json::to_value(env).unwrap_or_else(|_| json!({ "ok": true }))),
        None => Json(json!({ "ok": false, "empty": true })),
    }
}

/// 为 WebView 提供本地 `~/.dario-pet/skins/<skin_id>/<file>` 自定义皮肤贴图的安全只读静态服务
async fn get_skin_asset(
    AxumPath((skin_id, file_name)): AxumPath<(String, String)>,
) -> impl IntoResponse {
    let Some((full_path, mime)) = crate::skins::resolve_skin_asset(&skin_id, &file_name) else {
        return (StatusCode::NOT_FOUND, "skin asset not found").into_response();
    };
    match tokio::fs::read(&full_path).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, mime),
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "failed to read skin asset").into_response(),
    }
}

/// 为 WebView 提供本地 `~/.dario-pet/agents/<agent_id>/<file>` 自定义投喂角色贴图的安全只读静态服务
async fn get_agent_asset(
    AxumPath((agent_id, file_name)): AxumPath<(String, String)>,
) -> impl IntoResponse {
    let Some((full_path, mime)) = crate::agent_contract::resolve_agent_asset(&agent_id, &file_name)
    else {
        return (StatusCode::NOT_FOUND, "agent asset not found").into_response();
    };
    match tokio::fs::read(&full_path).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, mime),
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "failed to read agent asset").into_response(),
    }
}

/// 为 WebView 提供本地 `~/.dario-pet/taiko/<folder>/<file>` 自定义太鼓音频与 .tja 谱面的安全只读服务
async fn get_taiko_asset(
    AxumPath((folder, file_name)): AxumPath<(String, String)>,
) -> impl IntoResponse {
    let Some((full_path, mime)) = crate::taiko::resolve_taiko_asset(&folder, &file_name) else {
        return (StatusCode::NOT_FOUND, "taiko asset not found").into_response();
    };
    match tokio::fs::read(&full_path).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, mime),
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "failed to read taiko asset").into_response(),
    }
}

const FALLBACK_PORTS: &[u16] = &[17821, 27821, 37821, 57821, 47822, 0];

/// 优先绑定首选端口（默认 47821）；若端口被占用或落在 Windows Hyper-V/WinNAT 保留段（os error 10048），
/// 自动回退至可用本地端口，确保本地 Hook 服务、皮肤与太鼓音频服务 100% 启动成功。
pub fn bind_listener_with_fallback(preferred_port: u16) -> Result<(std::net::TcpListener, u16), String> {
    let mut candidates = Vec::with_capacity(1 + FALLBACK_PORTS.len());
    candidates.push(preferred_port);
    for &p in FALLBACK_PORTS {
        if p != preferred_port {
            candidates.push(p);
        }
    }

    let mut last_err = String::new();
    for port in candidates {
        let addr = format!("127.0.0.1:{}", port);
        match std::net::TcpListener::bind(&addr) {
            Ok(listener) => {
                listener
                    .set_nonblocking(true)
                    .map_err(|e| format!("设置非阻塞监听失败: {}", e))?;
                let actual_port = listener
                    .local_addr()
                    .map(|a| a.port())
                    .map_err(|e| format!("读取监听端口失败: {}", e))?;
                return Ok((listener, actual_port));
            }
            Err(e) => {
                last_err = format!("无法监听 {}: {}", addr, e);
            }
        }
    }
    Err(last_err)
}

pub async fn start_server_with_listener(
    std_listener: std::net::TcpListener,
    cb: Arc<dyn ServerCallbacks>,
) -> Result<(), String> {
    let app = build_router(cb);
    let listener = tokio::net::TcpListener::from_std(std_listener)
        .map_err(|e| format!("转换异步监听器失败: {}", e))?;
    axum::serve(listener, app)
        .await
        .map_err(|e| format!("HTTP 服务异常: {}", e))
}

pub async fn start_server(port: u16, cb: Arc<dyn ServerCallbacks>) -> Result<(), String> {
    let app = build_router(cb);
    let addr = format!("127.0.0.1:{}", port);
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .map_err(|e| format!("无法监听 {}: {}", addr, e))?;
    axum::serve(listener, app)
        .await
        .map_err(|e| format!("HTTP 服务异常: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bind_listener_falls_back_when_preferred_port_is_busy() {
        let occupied = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let busy_port = occupied.local_addr().unwrap().port();
        let (listener, actual_port) = bind_listener_with_fallback(busy_port).unwrap();
        assert_ne!(actual_port, busy_port);
        assert!(actual_port > 0);
        drop(listener);
        drop(occupied);
    }
}
