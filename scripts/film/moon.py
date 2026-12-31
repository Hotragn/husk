"""Moon phases for every day of 2027, and a page that shows them."""
import json, math
from datetime import datetime, timedelta, timezone

def phase(t):
    """0 new, 0.5 full: how far the Moon is ahead of the Sun (Meeus, short form)."""
    d = (t - datetime(2000, 1, 1, 12, tzinfo=timezone.utc)).total_seconds() / 86400
    r = math.radians
    sun = 280.466 + 0.98564736 * d + 1.915 * math.sin(r(357.529 + 0.98560028 * d))
    m, e = 134.963 + 13.064993 * d, 297.850 + 12.190749 * d
    moon = (218.316 + 13.176396 * d + 6.289 * math.sin(r(m)) + 1.274 * math.sin(r(2 * e - m))
            + 0.658 * math.sin(r(2 * e)) - 0.186 * math.sin(r(357.529 + 0.98560028 * d)))
    return ((moon - sun) % 360) / 360

start = datetime(2027, 1, 1, 12, tzinfo=timezone.utc)
days = [round(phase(start + timedelta(days=i)), 4) for i in range(365)]

full, t = [], start - timedelta(hours=12)
while t.year == 2027:
    if phase(t) < 0.5 <= phase(t + timedelta(hours=1)):
        full.append(t)
    t += timedelta(hours=1)
print("Full moons in 2027")
for f in full:
    print(f"  {f:%a %d %b}")

page = open("/work/moon/template.html").read()
open("/work/moon/index.html", "w").write(
    page.replace("__DAYS__", json.dumps(days)).replace("__FULL__", json.dumps([f.strftime("%Y-%m-%d") for f in full])))
print(f"wrote index.html: 365 days, {len(full)} full moons")
