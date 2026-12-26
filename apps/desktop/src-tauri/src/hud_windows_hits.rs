// Physical screen coordinates. Windows are in front-to-back order, including
// ineligible windows so a mark can never fall through to something behind it.
pub type Point = [f64; 2];
pub type Ink = Vec<Vec<Point>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect(pub i32, pub i32, pub i32, pub i32);

impl Rect {
    pub fn width(self) -> i32 {
        self.2 - self.0
    }
    pub fn height(self) -> i32 {
        self.3 - self.1
    }
    pub fn contains(self, [x, y]: Point) -> bool {
        self.0 as f64 <= x && x < self.2 as f64 && self.1 as f64 <= y && y < self.3 as f64
    }
    pub fn inside(self, r: Self) -> Option<Self> {
        let overlap = Self(
            self.0.max(r.0),
            self.1.max(r.1),
            self.2.min(r.2),
            self.3.min(r.3),
        );
        (overlap.2 > overlap.0 && overlap.3 > overlap.1).then_some(overlap)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Window {
    pub handle: usize,
    pub id: Option<[u8; 32]>,
    pub frame: Rect,
    pub visible: Rect,
    pub protected: bool,
}

// Clip at every edge, including windows wholly between pointer events.
// Retain disjoint runs when a mark crosses a foreground window and returns.
pub fn select(stack: &[Window], paths: &Ink) -> Result<Vec<(Window, Ink)>, ()> {
    let mut hits: Vec<(Window, Ink)> = Vec::new();
    let mut budget = 65536usize;
    for path in paths {
        let Some(&mut_start) = path.first() else {
            continue;
        };
        let mut prev = mut_start;
        let mut last = None;
        for &p in path {
            let [dx, dy] = [p[0] - prev[0], p[1] - prev[1]];
            let at = |t: f64| [prev[0] + dx * t, prev[1] + dy * t];
            let mut cuts = vec![0., 1.];
            for win in stack {
                let Rect(x, y, r, b) = win.visible;
                for (start, delta, min, max) in [(prev[0], dx, x, r), (prev[1], dy, y, b)] {
                    if delta == 0. {
                        continue;
                    }
                    for edge in [min, max] {
                        let t = (edge as f64 - start) / delta;
                        if t > 0. && t < 1. {
                            cuts.push(t);
                        }
                    }
                }
            }
            cuts.sort_unstable_by(f64::total_cmp);
            cuts.dedup();
            budget = budget.checked_sub(cuts.len() - 1).ok_or(())?;
            for part in cuts.windows(2) {
                let mid = at((part[0] + part[1]) * 0.5);
                let mut owners = stack.iter().filter(|w| w.visible.contains(mid));
                let owner = owners.next();
                if owner.is_some_and(|w| w.protected) || owners.any(|w| w.protected) {
                    return Err(());
                }
                let Some(w) = owner else {
                    last = None;
                    continue;
                };
                if w.id.is_none() {
                    return Err(());
                }
                let i = if let Some(i) = hits.iter().position(|(t, _)| t == w) {
                    i
                } else {
                    if hits.len() == 6 {
                        return Err(());
                    }
                    hits.push((w.clone(), vec![]));
                    hits.len() - 1
                };
                let ink = &mut hits[i].1;
                if last != Some(i) {
                    if ink.len() >= 32 {
                        return Err(());
                    }
                    ink.push(vec![at(part[0])]);
                }
                let line = ink.last_mut().ok_or(())?;
                if dx != 0. || dy != 0. {
                    if line.len() >= 1024 {
                        return Err(());
                    }
                    line.push(at(part[1]));
                }
                last = Some(i);
            }
            prev = p;
        }
    }
    if hits.is_empty() {
        return Err(());
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn win(handle: usize, x: i32, r: i32) -> Window {
        let frame = Rect(x, 0, r, 100);
        Window {
            handle,
            id: Some([handle as u8; 32]),
            frame,
            visible: frame,
            protected: false,
        }
    }
    #[test]
    fn crosses_occluder_between_events() {
        let hits = select(
            &[win(1, 20, 40), win(2, 0, 100)],
            &vec![vec![[1., 3.], [80., 3.]]],
        )
        .unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(
            hits[0].1,
            vec![vec![[1., 3.], [20., 3.]], vec![[40., 3.], [80., 3.]]]
        );
        assert_eq!(hits[1].1, vec![vec![[20., 3.], [40., 3.]]]);
    }
    #[test]
    fn blocked_or_unidentified_never_fall_through() {
        let mut hidden = win(1, -30, 20);
        hidden.id = None;
        let dot = vec![vec![[-3., 1.]]];
        assert!(select(&[hidden.clone(), win(2, -10, 50)], &dot).is_err());
        hidden.protected = true;
        assert!(select(&[win(2, -10, 50), hidden], &dot).is_err());
    }
    #[test]
    fn seventh_window_rejects_whole_group() {
        let stack = (0..7)
            .map(|i| win(i as usize, i * 10, i * 10 + 10))
            .collect::<Vec<_>>();
        let line = vec![vec![[1., 1.], [69., 1.]]];
        assert_eq!(select(&stack[..6], &line).unwrap().len(), 6);
        assert!(select(&stack, &line).is_err());
    }
}

// Divide one monitor into non-overlapping rectangles in stacking order.
// Unidentified and protected windows consume space but contribute no pixels.
pub fn tiles(screen: Rect, windows: &[Window]) -> Result<Vec<(usize, Vec<Rect>)>, ()> {
    let mut free = vec![screen];
    let mut out = vec![];
    if windows.len() > 128 {
        return Err(());
    }
    for (idx, w) in windows.iter().enumerate() {
        let mut next = vec![];
        let mut regions = vec![];
        for r in free {
            let Some(a) = r.inside(w.visible) else {
                next.push(r);
                continue;
            };
            if !w.protected && w.id.is_some() {
                regions.push(a);
            }
            next.extend(
                [
                    Rect(r.0, r.1, r.2, a.1),
                    Rect(r.0, a.3, r.2, r.3),
                    Rect(r.0, a.1, a.0, a.3),
                    Rect(a.2, a.1, r.2, a.3),
                ]
                .into_iter()
                .filter(|p| p.2 > p.0 && p.3 > p.1),
            );
        }
        free = next;
        if !regions.is_empty() {
            out.push((idx, regions));
        }
    }
    if out.is_empty() {
        return Err(());
    }
    Ok(out)
}

#[test]
fn current_screen_never_sees_under_a_blocker_or_across_displays() {
    let display = Rect(-200, 0, 0, 100);
    let win = |frame, id| Window {
        frame,
        visible: frame,
        handle: 1,
        id,
        protected: false,
    };
    let windows = [
        win(Rect(0, 0, 50, 50), Some([0; 32])),
        win(Rect(-150, 0, -100, 50), None),
        win(Rect(-300, 0, 100, 100), Some([1; 32])),
    ];
    let selected = tiles(display, &windows).unwrap();
    assert_eq!(selected.len(), 1);
    assert_eq!(selected[0].0, 2);
    let mut area = 0;
    for r in &selected[0].1 {
        assert_eq!(r.inside(display), Some(*r));
        assert!(r.inside(windows[1].visible).is_none());
        area += r.width() * r.height();
    }
    assert_eq!(area, 17500);
    assert!(tiles(display, &windows[..2]).is_err());
}
