//! A toolbar click arrives before the asynchronous request to expand the HUD.
//! Consume it once. Passive size changes must never take keyboard focus.
#[derive(Clone, Copy, Default)]
pub(super) struct Panel {
    active: bool,
    click: Option<u32>,
}

impl Panel {
    pub(super) fn press(&mut self, timestamp: u32) -> bool {
        self.click = Some(timestamp);
        self.active
    }

    pub(super) fn change(&mut self, active: bool) -> Option<u32> {
        let opening = active && !self.active;
        self.active = active;
        let time = self.click.take();
        // The keyboard shortcut has no associated mouse event. GTK takes
        // zero as the current event time.
        if opening {
            Some(time.unwrap_or(0))
        } else {
            time.filter(|_| active)
        }
    }

    pub(super) fn repaint(self, clipped: bool, recovery: bool) -> bool {
        self.active && clipped && !recovery
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_deliberate_open_or_active_click_requests_focus() {
        let mut panel = Panel::default();
        assert_eq!(panel.change(false), None);
        assert!(!panel.press(451));
        assert_eq!(panel.change(true), Some(451));
        assert_eq!(panel.change(true), None);
        assert!(panel.press(460));
        assert_eq!(panel.change(true), Some(460));
        assert!(panel.press(464));
        assert_eq!(panel.change(false), None);
        assert_eq!(panel.change(true), Some(0));
    }

    #[test]
    fn partial_paint_recovers_once_only_in_the_open_panel() {
        let mut panel = Panel::default();
        assert!(!panel.repaint(true, false));
        panel.change(true);
        assert!(!panel.repaint(false, false));
        assert!(panel.repaint(true, false));
        assert!(!panel.repaint(true, true));
        panel.change(false);
        assert!(!panel.repaint(true, false));
    }
}
