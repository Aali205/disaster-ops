# Sharing data between devices (realtime sync)

Without this, each browser keeps its own reports, incidents and tasks. A report sent from a phone does not appear on the operations dashboard on a laptop.

With sync turned on, every device that opens the site shares one copy of the data, stored in a free Supabase database:

- **Speed:** a citizen's report shows up in the operations room within a second or two.
- **Two-way:** decisions made in the operations room reach the citizen's phone.
- **Status:** the top bar of the operations room shows **مشاركة مباشرة بين الأجهزة** with a green dot while it is connected.

This is a bridge until Madar (the project backend) is hosted. It stores the app's state as it is, with no server logic.

## One-time setup (about 10 minutes)

1. **Create the project.** Sign in at <https://supabase.com> and create a new project (the free plan is enough). Choose any name, database password and region.
2. **Create the table.** In the project, open **SQL Editor**, paste the block below, and press **Run**:

   ```sql
   -- One row per room; the whole app state is kept in `state`.
   create table if not exists public.ops_rooms (
     id         text primary key,
     version    bigint not null default 1,
     state      jsonb  not null,
     updated_at timestamptz not null default now()
   );

   -- Demo access: anyone with the site's public key can read and write rooms.
   alter table public.ops_rooms enable row level security;
   create policy "demo read"   on public.ops_rooms for select to anon using (true);
   create policy "demo insert" on public.ops_rooms for insert to anon with check (true);
   create policy "demo update" on public.ops_rooms for update to anon using (true) with check (true);

   -- Tell devices the moment the row changes.
   alter publication supabase_realtime add table public.ops_rooms;
   ```

3. **Copy the address and key.** Open **Project Settings → API** and copy:
   - the **Project URL**, for example `https://abcd1234.supabase.co`
   - the **anon public** key. This key is designed to be public, so it can appear in the site's code.
4. **For local runs,** add both to `.env.local` in the project folder, then restart `npm run dev`:

   ```
   VITE_SYNC_URL=https://abcd1234.supabase.co
   VITE_SYNC_KEY=<anon public key>
   VITE_SYNC_ROOM=main
   ```

5. **For the live site,** add them on GitHub: open the repository, go to **Settings → Secrets and variables → Actions**, and add two **repository secrets**: `SYNC_URL` and `SYNC_KEY`. The next deploy picks them up.

## How it works

- **The data:** the whole app state (reports, incidents, tasks, closures, verifications, aid units, facility states, log) is stored as one row per room in `ops_rooms`.
- **Writes are conditional.** A device writes only if the row is still at the version that device last saw. If another device wrote first, the device reads the newer row, merges it with its own unsent changes item by item (by id), and writes again. When two people act at the same moment, both changes are kept.
- **Updates arrive by realtime.** Supabase Realtime tells each device as soon as the row changes. As a fallback, each open page also checks the version number every 4 seconds, which costs one tiny request.
- **Turning it off:** if `VITE_SYNC_URL` or `VITE_SYNC_KEY` is empty, sync is off and each browser keeps its own data, as before.
- **Rooms:** `VITE_SYNC_ROOM` separates rooms. Devices only share data when they use the same room name.

## Things to know

- **Reset:** **إعادة التجربة** (reset) clears the data on every connected device, not only the current one.
- **Simulation runs:** these are not shared. Each device recomputes a run from the same scenario and seed and gets the same result.
- **Open access:** anyone who has the site can read and change the room. That is fine for a training demo with made-up data. Do not enter real personal data.
- **Free-plan pause:** Supabase pauses free projects after about a week with no activity. To resume one, open the project in Supabase and press **Restore**.
