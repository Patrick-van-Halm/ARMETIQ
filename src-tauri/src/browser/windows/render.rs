use super::{Browser, Request, View, browser_error, schedule, tabs, with_browser};
use tauri::WebviewWindow;

/// One live browser action. Release its original tab even on cancellation or a project switch.
pub(super) struct Render {
    window: WebviewWindow,
    profile: String,
    id: u32,
}

impl Request {
    pub(super) async fn render(&self, view: View) -> Result<Render, String> {
        self.on_main(move |window, project| {
            with_browser(project, view, |tab| {
                let users = tab.render_users.get();
                if users == 0 && !tab.rendering() {
                    tab.view.set_visible(true).map_err(browser_error)?;
                }
                tab.render_users.set(users + 1);
                Ok(Render {
                    window: window.clone(),
                    profile: project.key.clone(),
                    id: tab.session.id,
                })
            })
        })
        .await
    }
}

impl Drop for Render {
    fn drop(&mut self) {
        let id = self.id;
        let profile = std::mem::take(&mut self.profile);
        let _ = schedule(self.window.clone(), move |_| {
            let release = |tab: &Browser| {
                let users = tab.render_users.get() - 1;
                tab.render_users.set(users);
                if users == 0 && !tab.rendering() {
                    tab.view.set_visible(false).map_err(browser_error)?;
                }
                Ok(())
            };
            // A closed tab no longer needs cleanup. ID zero belongs to the research view.
            if id == 0 {
                let _ = with_browser(&tabs::current(), View::Research, release);
            } else {
                let _ = tabs::project(Some(&profile)).with_open_tab(id, release);
            }
        });
    }
}
