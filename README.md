# NetBounce Resume Tracker

A web app for the resume desk. It tracks each candidate from the moment Sales closes them until a Marketing SR is working on the profile.

* Sales adds a candidate with the Candidate Resume Alteration Template and five document slots. The Resume Checklist, US ID Proof, Indian ID Proof and EAD Proof are required; Other Document is optional.
* The Manager assigns it to a specific person in the Internal or External resume team (for example "Internal · Ankita" or "External · Pratik"). A fixed 48-hour deadline starts immediately at assignment for both teams; no separate acceptance step is needed. An open request can be reassigned to another person in the same or the other team before it is Done.
* When the resume is done, the Manager selects the Marketing Manager. If that Manager has exactly one active TL, the profile is automatically assigned to that TL. The Marketing Manager can assign an SR from the profile's **View** screen; if no unique active TL is configured, the profile stays with the Manager for SR assignment. The SR-assignment timer starts at that handoff.
* A resume that misses its deadline shows as **Escalated**. If it is still open a set number of hours later (24 by default), Admin sees it too.
* The Marketing Manager gives the profile to a TL or straight to an SR. The TL gives it to an SR.
* Candidate lists across roles can be filtered by month and an inclusive date range; when both are selected, both filters apply. Admin, Marketing Managers and Marketing TLs can export the currently filtered candidates as XLSX or PDF.
* SRs (and their TL or manager) raise change requests with the Candidate Resume Alteration Template: candidate name, contact number, technology, technology-change choice, special requirements and the latest resume attachment. These go back to the Manager and follow the same steps.
* The External team has no login. Create a role with the **External resume team** access (for example "External Resume Team") and add External members to it; users whose only access is External resume team cannot sign in. The Manager assigns requests to them by name and records their steps on the **External timeline** tab.
* Every screen refreshes after a successful write through the existing Supabase Realtime `nb-chats` channel. Each client fetches only its own authorized state; polling remains a fallback if Realtime is unavailable. Half-filled forms are preserved during refreshes.
* Every candidate has a **Resume history**: every version (v1, v2, ...) with the date, request type, team, who wrote it, who raised the request, deadline and on-time status, notes, and a link to open that version's file, plus the full event timeline. The Assign dialog for a change request shows this history and pre-selects the person who wrote the latest version.
* Sales dashboards show a live feed of activity on their own and their direct reports' candidates, including change requests and new resume versions.
* Escalations are calculated whenever state refreshes. A deadline that passes without another write is picked up by the regular refresh/poll; no separate scheduler is required.
* Escalations tabs: Manager, Admin, Marketing Manager, Marketing TL and SR each have one, showing open and resolved escalations for what they can see. Sales sees escalations of its own candidates on its dashboard.

## Run it on Windows

You need **Node.js 18 or newer** (https://nodejs.org). Open PowerShell in the project folder and run:

```powershell
Copy-Item .env.example .env
npm install
```

Open `.env` and set a unique `ADMIN_PASSWORD` before starting the app. Then run:

```powershell
npm start
```

Open <http://localhost:3000>. Keep that terminal open while using the app; press **Ctrl+C** there to stop it. For development with automatic server restarts, use `npm run dev`.

Run only one app server on a port at a time. If `npm start` reports that port 3000 is already in use, the app is likely already running; use <http://localhost:3000> or stop the other server before starting another.

The VS Code **Go Live** button starts a static-file server, not the app's API. The project root page forwards to the app when it is running; if it is not, start it with `npm start` and open <http://localhost:3000>.

### First sign-in

Sign in with an active user's email and password provisioned in Supabase. Admin can add users and reset passwords from **Users & roles**. Users whose only permission is `resume.external` cannot sign in; the Manager records their work.

### Environment settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Local server port |
| `SUPABASE_URL` | Required | Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Required | Browser key used for Supabase Realtime |
| `SUPABASE_SECRET_KEY` | Required | Server-only key for PostgREST, Storage and Realtime; never commit it |

The server loads `.env` from the project folder. Keep `.env` private; it is excluded from Git. The current version stores application data in Supabase Postgres and files in the private Storage bucket `uploads` (profile photos use `avatars`). `DATA_DIR` is a legacy unused setting. `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `ADMIN_NAME` are used only when the Node demo seed creates its initial Admin; `SEED_DEMO=true` enables that seed and must stay `false` in normal/live deployments.

To change the port, edit `PORT` in `.env` and restart the app. Do **not** use `npm run reset` as a database migration or against a live Supabase project; schema changes use the additive SQL files in this repository.

## Adding users (Admin → Users & roles → + Add user)

Pick the role first. The form then asks only for what that role needs:

| Role | Fields |
| --- | --- |
| **SR** | Name, email, password, Marketing Manager, Marketing TL (only TLs under the chosen manager are listed) |
| **Marketing TL** | Name, email, password, Marketing Manager |
| **Any other role** (Manager, Sales Team Lead, Resume Team, Marketing Manager, Admin, or a role you created) | Name, email, password |

Create users in this order: Marketing Managers, then their TLs, then the SRs.
The new user signs in with the email and password you set. If you reset someone's password from Edit, they use the new password at their next sign-in.

## Demo data and multi-user testing

Use only a fresh **non-production** Supabase project for demo data. Both seed options refuse to run when `roles`, `users`, `candidates`, `requests`, `files` or `events` contains any row; they never update or delete existing records. Do not run either seed option against the live project.

### Option A — Node seed (`SEED_DEMO`)

1. In the Supabase SQL Editor for the non-production project, run `supabase-schema.sql`, then `supabase-migration.sql`, then `supabase-chats.sql` when NBChats is needed. For a fresh schema, the migration is harmless because it uses `IF NOT EXISTS`.
2. Create the private document bucket if it does not already exist:

   ```sql
   insert into storage.buckets (id, name, public)
   values ('uploads', 'uploads', false)
   on conflict (id) do nothing;
   ```

3. Point `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` in `.env` to that non-production project. Set `SEED_DEMO=true`, choose an `ADMIN_PASSWORD`, and run `npm start`.
4. The Node seed creates 8 roles, 16 users, 7 candidates, 9 requests and 21 events, including Internal/External assignees and a multi-version change-request history. It creates records only, not uploaded files; use **Sales → Add candidate** to test PDF, Word and image uploads.
5. Admin signs in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Other non-External demo users use `Welcome@123`, for example `sales@netbounceplacement.com`, `resume@netbounceplacement.com`, `sachin@netbounceplacement.com`, `rudra@netbounceplacement.com`, `mukesh@netbounceplacement.com` and `aman@netbounceplacement.com`. External users `shivam.external@netbounceplacement.com` and `pratik@netbounceplacement.com` intentionally cannot sign in; use them to test that restriction.
6. Set `SEED_DEMO=false` after seeding. A second seed run on the now non-empty database is skipped.

### Option B — SQL-only seed

Run `supabase-seed.sql` in the Supabase SQL Editor after the schema/migration/chat SQL above. It creates the same demo records with the empty-database guard. Its Admin login is `admin@netbounceplacement.com` with password `Welcome@123`; all other non-External demo users use the same demo password. Review `supabase-rls.sql` before exposing any project publicly.

## Roles are flexible

Roles are not fixed. Admin can add, rename or remove roles on **Users & roles** and choose what each role can do:

| Access | What it unlocks |
| --- | --- |
| Admin | Dashboard, all profiles and timelines, add candidates, full resume desk actions, all escalations, users & roles, login activity and settings. Admin can assign requests and profiles, upload completed resumes, send completed candidates to Marketing, raise changes and manage Marketing assignments. |
| Resume desk | Assign requests to a person (Internal or External), reassign open requests, update the External timeline, extend a deadline once, send completed candidates to a Marketing Manager, see escalations and the workload-by-person card |
| Sales | Add candidates, see your own and your direct reports' candidates |
| Internal resume team | Work on requests assigned to you (My queue) and upload final resumes; Manager/Admin can use the Mine / Whole team filter |
| External resume team (`resume.external`) | No login. The Manager assigns requests to this person by name and records the work |
| Marketing manager | Receive profiles, assign or reassign a TL/SR from **Profiles** or **View**, see escalations for their team (including late resumes headed to them) |
| Marketing team lead | Receive automatically assigned profiles and give them to SRs, see escalations for their team |
| SR | Own profiles, raise change requests, see escalations on their change requests |

A role can combine several of these. Each user sees the tabs for every access their role has.

Teams come from the Add user form: an SR sits under a Marketing TL, and a TL sits under a Marketing Manager. A role counts as an SR role if it has SR access, and as a TL role if it has Marketing team lead access, so renamed or new roles work the same way.

Internal resume team members only see the profiles assigned to them; the notes, documents and files of another internal member's profile stay private. Admin and the CV Manager can permanently delete a profile from its **View** box — the candidate, its requests, files and history are removed together.

## NBChats

* Every signed-in user gets a **Chats** tab: direct messages with any user (search by name or email on the left) and, for Admin only, group creation with members.
* Profile photos can be uploaded from the header **Photo** button; avatars are stored in the public `avatars` Storage bucket and shown in the header and chats.
* Type `@Full Name` in a message to mention someone: they get an in-app notification (header bell with unread count, hover for the message preview). Click a notification to open that chat.
* Messages, chats and notifications update instantly over **Supabase Realtime** (tables `chats`, `chat_members`, `messages`, `message_mentions`, `notifications`; see `supabase-chats.sql`).
* RLS is currently disabled project-wide. Before relying on chat privacy, enable RLS with member-only policies for these tables.

## Candidate documents and privacy

The Add candidate form has these fixed document slots (Admin can rename the labels in Settings; access and required flags cannot be changed):

| Document | Required | Restricted |
| --- | --- | --- |
| Resume Checklist | Yes | No |
| US ID Proof | Yes | Yes |
| Indian ID Proof | Yes | Yes |
| EAD Proof | Yes | Yes |
| Other Document | No | Yes |

The Resume Checklist and candidate notes are visible to everyone who can see that candidate. Restricted documents are visible only to Admin, the Manager / CV Manager, the Sales user who added the candidate and their direct Sales lead, and the Marketing Manager assigned to the candidate. The Internal and External resume team, Marketing TLs and SRs cannot view restricted documents, including by opening a download URL directly.

## Settings (Admin → Settings)

* Deadline options (hours)
* Hours after the deadline before Admin also sees the escalation
* Hours a profile can wait before it must reach an SR (the timer starts when the Manager sends the resume to a Marketing Manager)
* Labels for the five fixed document slots in the Add candidate form

## Where data lives

* Supabase Postgres stores users, candidates, requests, files metadata, events and chat data. Back up the Supabase project.
* Supabase Storage's private `uploads` bucket stores resumes and documents; the public `avatars` bucket stores profile photos.
* `supabase-schema.sql` is the base schema for a new project. `supabase-migration.sql` is the additive migration for `requests.assignee_id`; both use non-destructive `IF NOT EXISTS` statements.
* `supabase-seed.sql` is the optional SQL-only demo seed for a fresh non-production project; `server/seed.js` provides the equivalent `SEED_DEMO` flow.

## Project layout

```
server/index.js   API, sign-in, permissions, Supabase Realtime write broadcasts
server/db.js      Supabase client, settings, permissions, Storage helpers and seed init
server/seed.js    Guarded Supabase demo data seed
public/index.html Page shell
public/app.js     All dashboards and forms
public/login.js   Animated login screen
public/styles.css Styles
```

## Deploying

Run locally with Node.js 18+ using `npm start`, or deploy the API route files under `api/` to Vercel. Set the Supabase environment variables in the hosting provider and keep the `uploads` bucket private. Apply `supabase-schema.sql` only to a new project; for an existing project apply the additive `supabase-migration.sql` in the Supabase SQL Editor. `supabase-seed.sql` and `SEED_DEMO=true` are only for a fresh non-production project. Live screen refreshes use Supabase Realtime's `nb-chats` channel, not the old `/api/events` SSE endpoint.

## Using your real logo

The logo files are in `public/assets/` (`nb-mark.png` drives the particle animation on the login screen, `wordmark-white.png` sits on the login panel, `logo-color.png` is in the app header). `public/favicon.png` is the browser tab icon. Replace any of them with new versions of the same name.
