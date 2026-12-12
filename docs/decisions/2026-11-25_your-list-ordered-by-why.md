# Your list, ordered by why

Decision (2026-11-25, @joshxpierce): Uuli orders the open list by why each item matters to the user.

- Each open item is scored from four factors multiplied: how much the user cares (said or confirmed 1, a sure care 0.85, none 0.3; a care Uuli is only asking about counts as none), the stakes, how soon and how firm, and whether it fits now. It is placed Now (at most three), Today, Can wait, or Kept quiet. Kept quiet needs the AI's read to call it low stakes at 85 or more, touching no care, not taken on and not urgent.
- Overdue or due today, an ask waiting on the user, and an item due soon that is not a plan are never under Can wait by weight: each takes Now if it has room, else Today. Two holds place one there anyway, each saying why: Ask me tomorrow (until 9 AM on the user's next morning, `tomorrowMorning`), and protected time the user confirmed, which holds a waiting ask or due-soon item that is neither personal nor urgent until it ends. Protected time never holds what is overdue or due today.
- Protected time (evenings after 5:30, weekends) counts only once the user said or confirmed it. It makes work wait with when it comes back ("tomorrow at 9"); family, people they stay in touch with, what they love and plans do not wait.
- Each item's why is made from the factors that placed it ("Marco · Halden launch · due 5 PM, firm · about 20 minutes"), never invented. `my_list` gives each item its `place` and `why` (a why the never-say rules hold is left off and counted), and `work_waits_until`.

Code: `apps/core/src/lib/server/order/`.
