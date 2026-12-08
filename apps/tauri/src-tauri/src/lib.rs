//! The FlyCheck app: the web client's own bundle (frontend/dist-app, with the bundled data snapshot),
//! loaded from this package, plus Tauri's official geolocation plugin on mobile and the opener plugin (external links). No other plugin and no
//! command of the app's own; the capability (capabilities/main.json) grants only the geolocation calls
//! the client makes (watch, clear, check and request permissions) and the opener's open_url for https, tel
//! and mailto links.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        // The client's own click handler routes external links (frontend/src/lib/externalLinks.ts): one route.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build());

    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_geolocation::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running FlyCheck");
}
