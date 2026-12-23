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
* Every screen updates live. A click on one screen (a new candidate, an assignment, Done, a change request, a new user) shows on every other open screen in under a second, with no reload. Screens keep updating behind open dialogs and around half-filled forms, without losing what you typed.
* Every candidate has a **Resume history**: every version (v1, v2, ...) with the date, request type, team, who wrote it, who raised the request, deadline and on-time status, notes, and a link to open that version's file, plus the full event timeline. The Assign dialog for a change request shows this history and pre-selects the person who wrote the latest version.
* Sales dashboards show a live feed of activity on their own and their direct reports' candidates, including change requests and new resume versions.
* Escalations are pushed by the server the moment a deadline or limit passes, so nobody has to click anything for a resume to show as Escalated.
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

Sign in using the `ADMIN_EMAIL` and `ADMIN_PASSWORD` values in `.env`. On a fresh database, Admin must choose a new password immediately after signing in. The environment credentials are only used when the database is first created.

### Environment settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Local server port |
| `DATA_DIR` | `./data` | Folder for the database and uploaded files |
| `ADMIN_EMAIL` | `admin@netbounceplacement.com` | Initial Admin sign-in ID |
| `ADMIN_PASSWORD` | Set in `.env` | Initial Admin password; used only when creating the database |
| `ADMIN_NAME` | `Admin` | Initial Admin display name |
| `SEED_DEMO` | `false` | Set to `true` to create demo users and candidate records on a fresh database |

The server loads `.env` from the project folder. Keep `.env` private; it is excluded from Git. Without demo mode, a fresh database creates only the Admin role and account. To use demo records, set `SEED_DEMO=true` before the first start; this also creates the roles used by the sample team. Demo accounts use `Welcome@123`; do not use demo data for a live deployment.

To change the port, edit `PORT` in `.env` and restart the app. If you need a completely fresh database, stop the server and run `npm run reset`; **this permanently deletes the database and uploaded files**. The next start creates a new database and uses the current `.env` values.

## Adding users (Admin → Users & roles → + Add user)

Pick the role first. The form then asks only for what that role needs:

| Role | Fields |
| --- | --- |
| **SR** | Name, email, password, Marketing Manager, Marketing TL (only TLs under the chosen manager are listed) |
| **Marketing TL** | Name, email, password, Marketing Manager |
| **Any other role** (Manager, Sales Team Lead, Resume Team, Marketing Manager, Admin, or a role you created) | Name, email, password |

Create users in this order: Marketing Managers, then their TLs, then the SRs.
The new user signs in with the email and password you set, and is asked to choose their own password straight away.
If you reset someone's password from Edit, they are asked to change it again at their next sign-in.

## Sample data (optional)

To try the app with a sample team and sample candidates, start a fresh database with demo mode on:

```bash
npm run reset
SEED_DEMO=true npm start
```

Sample users (sachin@, resume@, rudra@, mukesh@, aman@ and others, all `@netbounceplacement.com`) use the password `Welcome@123`. The demo seed does not create Vivek Sharma or Neha Gupta. Run `npm run reset` again before going live.

## Roles are flexible

Roles are not fixed. Admin can add, rename or remove roles on **Users & roles** and choose what each role can do:

| Access | What it unlocks |
| --- | --- |
| Admin | Dashboard, all profiles and timelines, add candidates, full resume desk actions, all escalations, users & roles, login activity and settings. Admin can assign requests and profiles, upload completed resumes, send completed candidates to Marketing, raise changes and manage Marketing assignments. |
| Resume desk | Assign requests to a person (Internal or External), reassign open requests, update the External timeline, extend a deadline once, send completed candidates to a Marketing Manager, see escalations and the workload-by-person card |
| Sales | Add candidates, see your own and your direct reports' candidates |
| Internal resume team | Work on requests assigned to you (My queue, Mine / Whole team filter) and upload final resumes |
| External resume team | No login. The Manager assigns requests to this person by name and records the work |
| Marketing manager | Receive profiles, assign them to an SR from **View**, see escalations for their team (including late resumes headed to them) |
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

* `data/resume-tracker.sqlite`: the SQLite database. Back up this file.
* `data/uploads/`: uploaded resumes and documents.

The database engine is sql.js (SQLite in pure JavaScript), so `npm install` needs no compilers or build tools on Windows, macOS or Linux.

## Project layout

```
server/index.js   API, sign-in, permissions, live updates (Server-Sent Events)
server/db.js      Database tables, sample data, settings
public/index.html Page shell
public/app.js     All dashboards and forms
public/login.js   Animated login screen
public/styles.css Styles
```

## Deploying

Run it on any server with Node.js 18+, behind HTTPS (for example nginx or Caddy as a reverse proxy). Keep the `data/` folder on persistent storage. If you use nginx, turn off buffering for `/api/events` so live updates arrive straight away:

```
location /api/events { proxy_pass http://localhost:3000; proxy_buffering off; proxy_read_timeout 1h; }
```

## Using your real logo

The logo files are in `public/assets/` (`nb-mark.png` drives the particle animation on the login screen, `wordmark-white.png` sits on the login panel, `logo-color.png` is in the app header). `public/favicon.png` is the browser tab icon. Replace any of them with new versions of the same name.
