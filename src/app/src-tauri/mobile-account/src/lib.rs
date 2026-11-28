use tauri::{plugin::PluginHandle, Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_mobile_account);

pub struct MobileAccount<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> MobileAccount<R> {
    #[cfg(target_os = "ios")]
    pub fn speech(&self, command: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
        self.0.run_mobile_plugin(command, payload).map_err(|error| error.to_string())
    }

    pub fn call(
        &self,
        command: &str,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        self.0
            .run_mobile_plugin(command, payload)
            .map_err(|_| "The account operation could not complete on this device.".to_string())
    }
}

pub fn init<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("mobile-account")
        .setup(|app, api| {
            #[cfg(target_os = "ios")]
            let handle = api.register_ios_plugin(init_plugin_mobile_account)?;
            #[cfg(target_os = "android")]
            let handle = api.register_android_plugin(
                "com.shuangwu.marginalia.account",
                "MobileAccountPlugin",
            )?;
            app.manage(MobileAccount(handle));
            Ok(())
        })
        .build()
}
