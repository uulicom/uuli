//! Where the pill sits: five spots on each edge of a screen, and the frame a pill of a given size
//! takes at one. Every number is in points, from the top left of the main screen, y going down
//! (the space window bounds and `screencapture -R` use).

use serde::{Deserialize, Serialize};

/// Spots along each edge.
pub const SLOTS: u8 = 5;
/// Clear space between the pill and the edge it hugs.
pub const GAP: f64 = 6.0;
/// The 32 point row has a one point border and eight points of shadow space on each side.
pub const INSET: f64 = 8.0;
pub const DIAMETER: f64 = 34.0;
pub const SIDE: f64 = DIAMETER + 2.0 * INSET;
pub const CLOSED: (f64, f64) = (SIDE, SIDE);
/// WebKit keeps one drawing surface. Only the visible panel takes clicks.
pub const SURFACE: (f64, f64) = (640., 720.);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Top,
    Right,
    Bottom,
    Left,
}

/// One of the twenty spots: an edge and a place along it, 0 first (left or top).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    pub edge: Edge,
    pub slot: u8,
}

impl Anchor {
    /// Top centre: just below the notch on a Mac that has one.
    pub const DEFAULT: Anchor = Anchor {
        edge: Edge::Top,
        slot: 2,
    };

    /// Every spot, top edge first, then right, bottom and left.
    pub fn all() -> impl Iterator<Item = Anchor> {
        [Edge::Top, Edge::Right, Edge::Bottom, Edge::Left]
            .into_iter()
            .flat_map(|edge| (0..SLOTS).map(move |slot| Anchor { edge, slot }))
    }

    /// A stored anchor, with a slot no edge has put back in range.
    pub fn checked(self) -> Anchor {
        Anchor {
            edge: self.edge,
            slot: self.slot.min(SLOTS - 1),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

/// A display: its whole frame, and the part free of the menu bar, the notch and the Dock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
    pub id: u32,
    pub frame: Rect,
    pub free: Rect,
}

/// The point on the screen's edge a spot marks. Top and bottom spots sit at tenths across (the
/// third is the centre); side spots at sixths down, so no side spot shares a corner with one above
/// or below it.
pub fn spot(screen: &Screen, at: Anchor) -> (f64, f64) {
    let f = screen.free;
    let slot = f64::from(at.slot.min(SLOTS - 1));
    let across = f.x + f.w * (2.0 * slot + 1.0) / (2.0 * f64::from(SLOTS));
    let down = f.y + f.h * (slot + 1.0) / (f64::from(SLOTS) + 1.0);
    match at.edge {
        Edge::Top => (across, f.y + GAP),
        Edge::Bottom => (across, f.y + f.h - GAP),
        Edge::Left => (f.x + GAP, down),
        Edge::Right => (f.x + f.w - GAP, down),
    }
}

/// The frame a pill `w` by `h` takes at a spot. On the top it hangs down from its spot and on the
/// bottom it stands up from it, centred across. On a side it starts at the edge with its closed
/// row centred on the spot, and grows down. Always inside the free part of the screen.
pub fn frame(screen: &Screen, at: Anchor, (w, h): (f64, f64)) -> Rect {
    let (sx, sy) = spot(screen, at);
    let (x, y) = match at.edge {
        Edge::Top => (sx - w / 2.0, sy),
        Edge::Bottom => (sx - w / 2.0, sy - h),
        Edge::Left => (sx, sy - SIDE / 2.0),
        Edge::Right => (sx - w, sy - SIDE / 2.0),
    };
    let f = screen.free;
    let within = |v: f64, start: f64, room: f64, size: f64| {
        // A pill wider than the screen starts at its edge.
        v.min(start + room - size - GAP).max(start + GAP)
    };
    Rect {
        x: within(x, f.x, f.w, w),
        y: within(y, f.y, f.h, h),
        w,
        h,
    }
}

/// Match the page's alignment inside the fixed webview. The native panel
/// clips the rest, so a window resize never reflows the rendered page.
pub fn surface(at: Edge, panel: Rect) -> Rect {
    let (w, h) = SURFACE;
    let x = match at {
        Edge::Left => 0.,
        Edge::Right => panel.w - w,
        Edge::Top | Edge::Bottom => (panel.w - w) / 2.,
    };
    let y = if at == Edge::Bottom { panel.h - h } else { 0. };
    Rect { x, y, w, h }
}

/// The folded circle follows the pointer even when the drag began on a wide header.
pub fn dragged((x, y): (f64, f64)) -> Rect {
    Rect {
        x: x - SIDE / 2.0,
        y: y - SIDE / 2.0,
        w: SIDE,
        h: SIDE,
    }
}

/// Visible outline of a closed pill, in screen coordinates.
pub fn circle(screen: &Screen, at: Anchor) -> Rect {
    let f = frame(screen, at, CLOSED);
    Rect {
        x: f.x + INSET,
        y: f.y + INSET,
        w: DIAMETER,
        h: DIAMETER,
    }
}

/// Highlight and drop at the nearest visible circle.
pub fn nearest(screen: &Screen, (x, y): (f64, f64)) -> Anchor {
    let far = |at: &Anchor| {
        let r = circle(screen, *at);
        (r.x + r.w / 2.0 - x).powi(2) + (r.y + r.h / 2.0 - y).powi(2)
    };
    Anchor::all()
        .min_by(|a, b| far(a).total_cmp(&far(b)))
        .unwrap_or(Anchor::DEFAULT)
}

/// The screen a point is on, else the first (the main one).
pub fn screen_at(screens: &[Screen], point: (f64, f64)) -> Option<&Screen> {
    screens
        .iter()
        .find(|s| s.frame.contains(point))
        .or_else(|| screens.first())
}

/// The screen with this id, else the first (the main one): a display that was unplugged.
pub fn screen_of(screens: &[Screen], id: u32) -> Option<&Screen> {
    screens
        .iter()
        .find(|s| s.id == id)
        .or_else(|| screens.first())
}

/// A window spanning two displays belongs to the one showing most of it.
pub fn window_display(screens: &[Screen], window: Rect) -> Option<u32> {
    let mut best = None;
    let mut largest = 0.;
    for screen in screens {
        let f = screen.frame;
        let width = (f.x + f.w).min(window.x + window.w) - f.x.max(window.x);
        let height = (f.y + f.h).min(window.y + window.h) - f.y.max(window.y);
        if width > 0. && height > 0. && width * height > largest {
            largest = width * height;
            best = Some(screen.id);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_the_clip_keeps_the_same_surface_at_the_dock() {
        let screen = laptop();
        for edge in [Edge::Top, Edge::Right, Edge::Bottom, Edge::Left] {
            let anchor = Anchor { edge, slot: 2 };
            let position = |size| {
                let panel = frame(&screen, anchor, size);
                let view = surface(edge, panel);
                assert!(view.x <= 0. && view.y <= 0.);
                assert!(view.x + view.w >= panel.w && view.y + view.h >= panel.h);
                (panel.x + view.x, panel.y + view.y, view.w, view.h)
            };
            for size in [(306., 122.), (450., 122.), (322., 122.), (231., 122.)] {
                assert_eq!(position(CLOSED), position(size));
            }
        }
    }

    #[test]
    fn focus_follows_the_window_across_the_origin() {
        let mut left = laptop();
        left.id = 2;
        left.frame.x = -left.frame.w;
        let screens = [laptop(), left];
        let mut window = Rect {
            x: -600.,
            y: 150.,
            w: 900.,
            h: 500.,
        };
        assert_eq!(window_display(&screens, window), Some(2));
        window.x = -200.;
        assert_eq!(window_display(&screens, window), Some(1));
        window.y = -1000.;
        assert_eq!(window_display(&screens, window), None);
    }

    /// A 1512 by 982 laptop screen: a 38 point notch and menu bar above, a 70 point Dock below.
    fn laptop() -> Screen {
        Screen {
            id: 1,
            frame: Rect {
                x: 0.0,
                y: 0.0,
                w: 1512.0,
                h: 982.0,
            },
            free: Rect {
                x: 0.0,
                y: 38.0,
                w: 1512.0,
                h: 874.0,
            },
        }
    }

    #[test]
    fn there_are_five_spots_on_each_of_the_four_edges() {
        let all: Vec<Anchor> = Anchor::all().collect();
        assert_eq!(all.len(), 20);
        for edge in [Edge::Top, Edge::Right, Edge::Bottom, Edge::Left] {
            assert_eq!(all.iter().filter(|a| a.edge == edge).count(), 5);
        }
    }

    #[test]
    fn the_default_spot_is_centred_just_below_the_notch() {
        let s = laptop();
        let (x, y) = spot(&s, Anchor::DEFAULT);
        assert_eq!(x, 756.0);
        assert_eq!(y, 38.0 + GAP);
        let f = frame(&s, Anchor::DEFAULT, CLOSED);
        assert_eq!(f.x + f.w / 2.0, 756.0);
        assert_eq!(f.y, 44.0);
    }

    #[test]
    fn a_pill_on_the_bottom_grows_up_and_one_on_the_top_grows_down() {
        let s = laptop();
        let top = Anchor {
            edge: Edge::Top,
            slot: 2,
        };
        let bottom = Anchor {
            edge: Edge::Bottom,
            slot: 2,
        };
        let closed = frame(&s, top, CLOSED);
        let open = frame(&s, top, (420.0, 300.0));
        assert_eq!(closed.y, open.y);
        let closed = frame(&s, bottom, CLOSED);
        let open = frame(&s, bottom, (420.0, 300.0));
        assert_eq!(closed.y + closed.h, open.y + open.h);
        // Above the Dock, never under it.
        assert_eq!(open.y + open.h, 38.0 + 874.0 - GAP);
    }

    #[test]
    fn a_pill_on_a_side_keeps_its_row_in_place_as_it_opens() {
        let s = laptop();
        for edge in [Edge::Left, Edge::Right] {
            let at = Anchor { edge, slot: 1 };
            let closed = frame(&s, at, CLOSED);
            let open = frame(&s, at, (420.0, 300.0));
            assert_eq!(closed.y, open.y);
        }
        let right = frame(
            &s,
            Anchor {
                edge: Edge::Right,
                slot: 1,
            },
            (420.0, 300.0),
        );
        assert_eq!(right.x + right.w, 1512.0 - GAP);
    }

    #[test]
    fn every_spot_keeps_an_open_pill_on_the_screen() {
        let s = laptop();
        for at in Anchor::all() {
            let f = frame(&s, at, (460.0, 520.0));
            assert!(
                f.x >= s.free.x && f.x + f.w <= s.free.x + s.free.w,
                "{at:?}"
            );
            assert!(
                f.y >= s.free.y && f.y + f.h <= s.free.y + s.free.h,
                "{at:?}"
            );
        }
    }

    #[test]
    fn at_every_marker_the_dragged_circle_matches_the_landed_one() {
        let screen = laptop();
        for at in Anchor::all() {
            let r = circle(&screen, at);
            assert_eq!((r.w, r.h), (34.0, 34.0));
            let pointer = (r.x + r.w / 2.0, r.y + r.h / 2.0);
            assert_eq!(nearest(&screen, pointer), at);
            assert_eq!(dragged(pointer), frame(&screen, at, CLOSED));
        }
    }

    #[test]
    fn the_nearest_spot_to_each_spot_is_itself() {
        let s = laptop();
        for at in Anchor::all() {
            assert_eq!(nearest(&s, spot(&s, at)), at);
        }
        // Dropped in the middle of the left edge.
        assert_eq!(
            nearest(&s, (20.0, 480.0)),
            Anchor {
                edge: Edge::Left,
                slot: 2
            }
        );
    }

    #[test]
    fn a_second_screen_to_the_left_has_its_own_spots() {
        let side = Screen {
            id: 2,
            frame: Rect {
                x: -1920.0,
                y: -100.0,
                w: 1920.0,
                h: 1080.0,
            },
            free: Rect {
                x: -1920.0,
                y: -75.0,
                w: 1920.0,
                h: 1055.0,
            },
        };
        let screens = [laptop(), side];
        assert_eq!(screen_at(&screens, (-500.0, 300.0)).map(|s| s.id), Some(2));
        assert_eq!(screen_at(&screens, (9000.0, 300.0)).map(|s| s.id), Some(1));
        assert_eq!(screen_of(&screens, 7).map(|s| s.id), Some(1));
        let (x, _) = spot(&side, Anchor::DEFAULT);
        assert_eq!(x, -960.0);
    }

    #[test]
    fn a_stored_slot_out_of_range_comes_back_in_range() {
        let odd = Anchor {
            edge: Edge::Left,
            slot: 9,
        };
        assert_eq!(odd.checked().slot, 4);
    }
}
