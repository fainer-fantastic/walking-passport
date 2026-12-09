# Walking Passport

Our walking miles from Apple Health, added up and carried across the map.
The journey is a route of countries, territories, states and provinces, one after another. Each place is a leg: walk its full width (on top of the miles that got you through the places before it) and it earns a passport stamp. The route mixes tiny, small and big places, so a quick Vatican City can follow a long Cyprus. The really big ones (the US, Canada, Russia) join the route as the journey goes on, once you've walked a few thousand miles.

Everyone in the family has **their own passport** from their own miles, and the **family passport** adds everyone's miles together. Family stamps are the ones that earn a dinner from that place. A weekly race and a "Together" bar show who walked what.

- **The website** (GitHub Pages) shows the running total, a map of the place we're walking across and the one we just crossed, facts about it from Wikipedia, its cuisine and some recipes, the dinners waiting to be cooked, what's coming up next, and every stamp so far.
- **Each person's iPhone** sends their miles each day with one Shortcut. Nothing to install, nothing to reinstall.
- **GitHub** receives the miles, saves them in `data/walks.json` and republishes the site, all in about a minute.

```
iPhone Shortcut  ──(daily miles)──▶  GitHub Action  ──▶  data/walks.json  ──▶  website
```

## What's in here

| Path | What it is |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The website |
| `config.json` | Title, start date, family members, which places count (see below) |
| `data/walks.json` | Miles per day for each person. The Shortcuts fill this in. |
| `data/places.json` | 336 countries, territories, US states, Canadian provinces and Mexican states, with the distance across each |
| `data/shapes/` | One map outline per place |
| `data/world.json` | The background world map |
| `data/walking-journey-distances.xlsx` | The same distance table as a spreadsheet |
| `scripts/record-walk.mjs` | Merges the miles your phone sends into `walks.json` |
| `.github/workflows/journey.yml` | Runs the script and publishes the site |

## Setup (about 20 minutes, once)

### 1. Put the files on GitHub

1. On github.com, create a new repository, for example `walking-passport`.
   It needs to be **public** for free GitHub Pages. It only holds daily mileage and the site itself; your token never goes in it.
2. Upload everything in this folder (drag the files and folders onto the repo's "Add file → Upload files" page, or push with git).
   Make sure the hidden `.github` folder comes along. If your upload skips it, create the file `.github/workflows/journey.yml` by hand with "Add file → Create new file" and paste its contents.

### 2. Turn on the website

1. Repo → **Settings → Pages**.
2. Under "Build and deployment", set **Source** to **GitHub Actions**.
3. Go to the **Actions** tab, pick **Journey**, and press **Run workflow**. In a minute the site is live at `https://YOUR-USERNAME.github.io/walking-passport/`.

### 3. Make a key for your phone

1. github.com → your photo → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Name it `Walking Passport phone`. Set the longest expiration you're comfortable with (GitHub allows up to a year; set a calendar reminder to renew it).
3. **Repository access:** Only select repositories → `walking-passport`.
4. **Permissions → Repository permissions → Contents: Read and write.** Nothing else.
5. Generate, and copy the token (starts with `github_pat_`). It only works on this one repo.

### 4. Build the Shortcut on your iPhone

Open the **Shortcuts** app → **+** → name it **Send Walk to Passport**. Add these actions in order:

1. **Find Health Samples**
   - Type: **Walking + Running Distance**
   - Add filter: **Start Date** *is in the last* **7 days**
   - **Group By: Day** (this turns hundreds of little samples into one total per day)
   - Sort by Start Date, Oldest First
2. **Repeat with Each** item in *Health Samples*. Inside the repeat:
   1. **Get Details of Health Sample** → **Start Date** (of *Repeat Item*)
   2. **Format Date** → Date Format: **Custom**, format string `yyyy-MM-dd`
   3. **Get Details of Health Sample** → **Value** (of *Repeat Item*)
   4. **Text**: `"` *Formatted Date* `":"` *Value* `"`
      (so each line looks like `"2026-12-01":"4.21"`)
3. After the repeat ends: **Combine Text** → *Repeat Results*, separator **Custom** → `,`
4. **Text**:
   ```
   {"event_type":"walk","client_payload":{"walker":"steve","days":{ Combined Text }}}
   ```
   (put the *Combined Text* variable where it says Combined Text; `steve` is whose miles these are)
5. **Get Contents of URL**
   - URL: `https://api.github.com/repos/YOUR-USERNAME/walking-passport/dispatches`
   - Method: **POST**
   - Headers:
     - `Authorization` → `Bearer github_pat_…your token…`
     - `Accept` → `application/vnd.github+json`
     - `Content-Type` → `application/json`
   - Request Body: **File** → choose the *Text* from step 4

Run it once by hand. The first time, iPhone asks to share Health data with Shortcuts; allow **Walking + Running Distance**. A successful run returns nothing (GitHub answers "204 No Content"), and within a minute or two the **Actions** tab shows a green "Journey" run and the site shows your miles.

Tips:
- Health uses your preferred unit. If yours shows kilometres, add `"unit":"km",` right after `"client_payload":{` in step 4.
- Re-sending a day replaces it, so sending the last 7 days every time is safe and fills in any day the phone missed.
- To load your history, temporarily change step 1 to *the last 90 days* (or more), run it once, then change it back.

#### Optional: count cycling too

Cycling miles count at a fraction of a walking mile (one third by default; see `cyclingWeight` below), so a long ride helps without swamping the walking. The site shows each person's walking and cycling miles separately and uses the weighted total for stamps. In the Shortcut, make the cycling half the same way as the walking half, then send both together:

1. After the walking steps (the Combine Text from step 3), add another **Find Health Samples** with Type **Cycling Distance**, the same filters (last 7 days, **Group By: Day**, oldest first).
2. Add a second **Repeat with Each** with the same four inner actions as before (date, format `yyyy-MM-dd`, value, then the `"date":"value"` text), and a second **Combine Text** with separator `,`. Use the **Rename** option on the two Combine Text results so you can tell them apart: *Walking* and *Cycling*.
3. In the final **Text** (step 4), add a `cycling` field:
   ```
   {"event_type":"walk","client_payload":{"walker":"steve","days":{ Walking },"cycling":{ Cycling }}}
   ```
   If someone never cycles, `"cycling":{}` is fine. Everything else stays the same, and a Shortcut without cycling keeps working.

### 5. Add the rest of the family

For each person, on your iPhone: open the Shortcut's **⋯** menu → **Share** → **Copy iCloud Link**, and send it to them. On their iPhone they:

1. Open the link and tap **Add Shortcut**.
2. Change `steve` in step 4 to their own name: lowercase, no spaces (`jamie`, `zay`…).
3. Run it once and allow **Walking + Running Distance**.
4. Set up the daily automation (next section).

Then add them to `walkers` in `config.json` with the name to show on the site, for example `"jamie": "Jamie"`. (Someone who isn't listed still shows up, with their name capitalized, as soon as their first miles arrive.)

The shared Shortcut carries your GitHub key inside it. That's fine within the family, but don't post the link anywhere public. If a link ever leaks, delete the key on GitHub, make a new one and update everyone's Shortcut.

Each person needs an iPhone that's with them when they walk; Apple Watch miles count too, since they sync to the phone.

### 6. Make it automatic

On each phone: Shortcuts → **Automation** → **+** → **Time of Day** → pick a time → **Daily** → **Run Immediately** → choose *Send Walk to Passport*.

iPhone keeps Health data locked while the phone is locked, so pick a time when you're usually using your phone (morning coffee, say). If a run happens while it's locked, nothing breaks: the next run sends the missed days too. Another good trigger is **App → Fitness → Is Closed**.

## Settings (`config.json`)

| Setting | What it does |
| --- | --- |
| `title`, `subtitle` | The heading on the page |
| `startDate` | Miles before this date don't count. Set it to the day your journey starts. |
| `cyclingWeight` | How much one cycling mile counts toward the journey. `0.33` means three cycling miles equal one walking mile. Use `1` to count them equally. |
| `walkers` | Family members: the name in their Shortcut, and the name to show. `{"steve": "Steve", "jamie": "Jamie"}` |
| `defaultWalker` | Whose miles they are when a Shortcut doesn't say |
| `measure` | `"miles"` uses each place's main landmass. `"milesIslands"` includes nearby islands (Japan becomes 1,864 miles instead of 775). |
| `routeStyle` | `"mixed"` (the default): a shuffled route of tiny, small and big places, with the biggest arriving later. `"smallest-first"`: the old rule, where every place is crossed once your total reaches its width. |
| `routeSeed` | Which shuffle of the route. Any whole number; change it for a different route. Everyone's passport follows the same route. |
| `placeTypes` | Which kinds of place give stamps: `Country`, `Territory`, `UK nation`, `US state`, `Canadian province`, `Canadian territory`, `Mexican state`, `Continent` |
| `dinnerTypes` | Which family stamps go on the "Dinners waiting" list. For fewer dinners, keep just `["Country"]`. |

Edit the file on github.com (pencil icon) and commit; the site republishes itself.

## Good to know

- If several phones send at nearly the same moment, GitHub may skip a run that was waiting in line. Nothing is lost for good: each Shortcut re-sends the last 7 days, so the next day's run fills the gap.
- The buttons at the top switch between the family passport and each person's. Each person can bookmark their own: `…/walking-passport/?who=jamie`.
- Each passport celebrates its own new stamps the next time you open it. Dinners come from the family passport only.
- "Dinner done" ticks are saved in each phone's browser, so each family member's phone keeps its own.
- The site pulls place summaries from Wikipedia and recipes from TheMealDB (where it has that country's cuisine) live, when you open a place. "Find recipes" and "Cooking videos" work for every place.
- The distance across is the longest straight line between any two points of a place's land, measured on Natural Earth's 1:10m outlines. The outlines are too coarse for Vatican City and Monaco, so those two use official figures.
- Sending miles by hand works too, from any computer with the token:
  ```
  curl -X POST https://api.github.com/repos/YOUR-USERNAME/walking-passport/dispatches \
    -H "Authorization: Bearer github_pat_…" -H "Accept: application/vnd.github+json" \
    -d '{"event_type":"walk","client_payload":{"walker":"steve","days":{"2026-12-01":4.2}}}'
  ```
