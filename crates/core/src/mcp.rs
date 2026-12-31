//! `shibapix mcp`: speaks the Model Context Protocol on stdin and stdout, and passes every question on to
//! the running app. It never opens the library itself, so there is only one program writing to it.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation, ListToolsResult,
    PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool, ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde_json::{Value, json};

use crate::ai;
use crate::local_api::{Access, access_file};

const CLOSED: &str = "ShibaPix is not open, or AI access is turned off. Ask the user to open ShibaPix and turn on \
Settings > AI access, then try again.";

/// The same folder the app uses.
pub fn default_data_dir(app_id: &str) -> Option<PathBuf> {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) {
        var("LOCALAPPDATA")?
    } else if cfg!(target_os = "macos") {
        var("HOME")?.join("Library/Application Support")
    } else {
        var("XDG_DATA_HOME").filter(|p| p.is_absolute()).or_else(|| Some(var("HOME")?.join(".local/share")))?
    };
    Some(base.join(app_id))
}

pub struct Bridge {
    data_dir: PathBuf,
    http: reqwest::Client,
}

impl Bridge {
    pub fn new(data_dir: &Path) -> reqwest::Result<Self> {
        // A system-wide proxy must not get to see this.
        let http = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(300)).build()?;
        Ok(Self { data_dir: data_dir.into(), http })
    }

    /// Read every time, since the app writes a new one whenever it starts.
    fn access(&self) -> Option<Access> {
        serde_json::from_slice(&std::fs::read(access_file(&self.data_dir)).ok()?).ok()
    }

    async fn ask(&self, tool: &str, args: Value) -> Result<Value, String> {
        let access = self.access().ok_or(CLOSED)?;
        let request = self.http.post(format!("{}/v1/tools/{tool}", access.url)).bearer_auth(access.token);
        let response = request.json(&args).send().await.map_err(|e| {
            if e.is_timeout() { "ShibaPix took too long to answer".to_string() } else { CLOSED.to_string() }
        })?;
        let ok = response.status().is_success();
        let answer: Value = response.json().await.map_err(|_| CLOSED.to_string())?;
        if ok { Ok(answer) } else { Err(answer["error"].as_str().unwrap_or(CLOSED).to_string()) }
    }
}

impl ServerHandler for Bridge {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("shibapix", env!("CARGO_PKG_VERSION")))
            .with_instructions(ai::INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tools = ai::tools().into_iter().map(|t| {
            let schema = t.schema.as_object().cloned().unwrap_or_default();
            let hints = if t.changes {
                ToolAnnotations::new().read_only(false).destructive(false).open_world(false)
            } else {
                ToolAnnotations::new().read_only(true)
            };
            let mut tool = Tool::new(t.name, t.description, Arc::new(schema)).with_annotations(hints);
            tool.title = Some(t.title.into());
            tool
        });
        Ok(ListToolsResult::with_all_items(tools.collect()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if !ai::tools().iter().any(|t| t.name == request.name) {
            return Err(ErrorData::invalid_params(format!("unknown tool: {}", request.name), None));
        }
        let args = request.arguments.map_or(json!({}), Value::Object);
        let result = match self.ask(&request.name, args).await {
            Ok(answer) => {
                let mut content = vec![ContentBlock::text(answer["data"].to_string())];
                for image in answer["images"].as_array().into_iter().flatten() {
                    if let (Some(data), Some(mime)) = (image["base64"].as_str(), image["mime_type"].as_str()) {
                        content.push(ContentBlock::image(data, mime));
                    }
                }
                CallToolResult::success(content)
            }
            Err(message) => CallToolResult::error(vec![ContentBlock::text(message)]),
        };
        Ok(result.into())
    }
}

/// Runs until the assistant closes the connection.
pub async fn serve_stdio(data_dir: &Path) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let service = Bridge::new(data_dir)?.serve(rmcp::transport::stdio()).await?;
    service.waiting().await?;
    Ok(())
}
