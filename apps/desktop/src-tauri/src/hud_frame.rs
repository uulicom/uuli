//! A HUD has one resting point in physical display coordinates. A larger
//! transient frame may hit the work area edge without moving that point.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    Compact,
    Notify,
    Hover,
    Panel,
    Canvas,
}

impl Shape {
    pub fn logical(self) -> (f64, f64) {
        match self {
            Self::Compact => (40., 40.),
            Self::Notify => (80., 80.),
            Self::Hover => (320., 48.),
            Self::Panel => (420., 460.),
            Self::Canvas => (1200., 880.),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub fn center(self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }

    pub fn initial(self, scale: f64) -> (i32, i32) {
        let inset = 22. + Shape::Compact.logical().1 / 2.;
        (
            self.center().0,
            self.y + self.height - (inset * scale).round() as i32,
        )
    }

    pub fn frame(self, anchor: (i32, i32), shape: Shape, scale: f64) -> Self {
        let pixels = |units: f64| (units * scale).round() as i32;
        let (w, h) = shape.logical();
        let width = pixels(w).clamp(1, self.width.max(1));
        let height = pixels(h).clamp(1, self.height.max(1));
        let offset = match shape {
            Shape::Panel => pixels(24.),
            _ => height / 2,
        };
        Self {
            x: (anchor.0 - width / 2).clamp(self.x, self.x + (self.width - width).max(0)),
            y: (anchor.1 - offset).clamp(self.y, self.y + (self.height - height).max(0)),
            width,
            height,
        }
    }
}

pub struct Placement {
    rest: Option<(i32, i32)>,
    pub dragging: bool,
}

impl Placement {
    pub const NEW: Self = Self {
        rest: None,
        dragging: false,
    };

    pub fn next(&mut self, screen: Rect, scale: f64, shape: Shape, moved: Option<Rect>) -> Rect {
        // A larger panel shifted inward at the edge never becomes the new anchor.
        let point = moved
            .map(Rect::center)
            .or(self.rest)
            .unwrap_or_else(|| screen.initial(scale));
        let rest = screen.frame(point, Shape::Compact, scale).center();
        self.rest = Some(rest);
        self.dragging = false;
        screen.frame(rest, shape, scale)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Shape::*;

    const SCREEN: Rect = Rect {
        x: -2560,
        y: -280,
        width: 2560,
        height: 1440,
    };

    #[test]
    fn returning_to_compact_never_inherits_the_expanded_clamp() {
        for scale in [1., 1.25, 1.5, 1.75, 2.] {
            for anchor in [SCREEN.initial(scale), (-2520, -240), (-40, 1120)] {
                let mut placement = Placement::NEW;
                let original = SCREEN.frame(anchor, Compact, scale);
                let rest = placement.next(SCREEN, scale, Compact, Some(original));
                assert_eq!(rest.center(), anchor);
                for shape in [Hover, Notify, Panel, Canvas, Panel, Notify, Hover, Compact] {
                    let frame = placement.next(SCREEN, scale, shape, None);
                    assert!(frame.x >= SCREEN.x && frame.y >= SCREEN.y);
                    assert!(frame.x + frame.width <= SCREEN.x + SCREEN.width);
                    assert!(frame.y + frame.height <= SCREEN.y + SCREEN.height);
                    if shape == Compact {
                        assert_eq!(frame, rest);
                    }
                }
            }
        }
    }

    #[test]
    fn a_dragged_mark_stays_centered_on_a_secondary_display() {
        let dragged = Rect {
            x: -1940,
            y: -40,
            width: 400,
            height: 60,
        };
        let anchor = dragged.center();
        let mut placement = Placement::NEW;
        let primary = Rect {
            x: 0,
            y: 0,
            ..SCREEN
        };
        placement.next(primary, 2., Hover, None);
        placement.next(SCREEN, 1.25, Panel, Some(dragged));
        for shape in [Compact, Hover, Notify] {
            assert_eq!(placement.next(SCREEN, 1.25, shape, None).center(), anchor);
        }
        let panel = placement.next(SCREEN, 1.25, Panel, None);
        assert_eq!(panel.center().0, anchor.0);
        assert_eq!(panel.y + 30, anchor.1);
    }

    #[test]
    fn small_displays_and_detached_monitors_keep_the_controls_reachable() {
        let area = Rect {
            x: 32,
            y: 27,
            width: 640,
            height: 400,
        };
        assert_eq!(area.frame(SCREEN.center(), Panel, 2.), area);
        let compact = area.frame(area.initial(2.), Compact, 2.);
        assert_eq!(
            compact,
            Rect {
                x: 312,
                y: 303,
                width: 80,
                height: 80
            }
        );
    }
}
