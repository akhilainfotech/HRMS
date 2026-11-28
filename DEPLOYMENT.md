# Production deployment

Use the two existing Vercel projects as separate apps:

- HRMS website: `hrms-bmhx.vercel.app`, Root Directory `Web`.
- Face API: `hrms-psi-two.vercel.app`, Root Directory `services/face-api`.

The Face API project must build the Dockerfile. `services/face-api/vercel.json` selects Vercel's Container framework; the Docker build downloads the official YuNet and SFace ONNX files and verifies their SHA-256 digests. This Container runtime is currently in beta and uses Vercel's usage-based function billing.

## Face API Vercel project

Keep its Root Directory as `services/face-api`. Set these Production environment variables:

- `FACE_API_TOKEN`: a new random token that is also set on the website project
- `SUPABASE_URL`: the Supabase project URL
- `SUPABASE_SECRET_KEY`: a newly rotated Supabase secret key
- `FACE_BUCKET`: `employee-face-photos` (optional; matches the private bucket created by the Supabase migration and the service default)
- `MAX_IMAGE_BYTES`: `4194304` (optional; this is the code default)

Remove any stale `FACE_DETECTOR_MODEL` or `FACE_RECOGNITION_MODEL` overrides unless they match `/models/face_detection_yunet_2023mar.onnx` and `/models/face_recognition_sface_2021dec.onnx`. The Dockerfile provides those paths and installs the files.

After deploying, visit `https://hrms-psi-two.vercel.app/health`. The API's `/` route intentionally returns `{"detail":"Not Found"}`. `/health` should show `models_ready: true`; it will show `threshold_configured: false` until a threshold is calibrated. Keep attendance verification disabled until that calibration is completed with representative, consented images.

## HRMS website Vercel project

Keep its Root Directory as `Web` and deploy it as a Next.js project. Set these Production environment variables:

- `NEXT_PUBLIC_SUPABASE_URL`: the Supabase project URL
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: the Supabase publishable key
- `SUPABASE_SECRET_KEY`: the newly rotated Supabase secret key
- `FACE_API_URL`: `https://hrms-psi-two.vercel.app` (no `/health` or trailing slash)
- `FACE_API_TOKEN`: the same new random token set in the Face API project

Redeploy the website after saving its variables. The Android app's `EXPO_PUBLIC_API_BASE_URL` must point to `https://hrms-bmhx.vercel.app`, not the Face API.

The attendance and employee-enrollment routes limit photos to 4 MB to stay under Vercel Functions' 4.5 MB request-body limit. The mobile camera capture quality is reduced to help stay within that limit.

## Android release

The Android app signs in to the same Supabase project and calls the website's Next.js API. It must not call the Face API directly or contain `FACE_API_TOKEN` or `SUPABASE_SECRET_KEY`.

1. From `Mobile/`, copy `.env.example` to `.env.local` for local development. Keep `EXPO_PUBLIC_API_BASE_URL` set to `https://hrms-bmhx.vercel.app`.
2. Install the EAS CLI (`npm install --global eas-cli`) and sign in (`eas login`). Link this app to your Expo account (`eas build:configure`); this adds an Expo project ID to `app.json`.
3. Add `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `EXPO_PUBLIC_API_BASE_URL` to the Expo project's `preview` and `production` environments. These `EXPO_PUBLIC_` values are bundled into the app and must be treated as public. Do not upload `.env`/`.env.local` as a substitute for cloud build variables.
4. Build and install an internal test APK with `eas build --platform android --profile preview`.
5. For Google Play, build an Android App Bundle with `eas build --platform android --profile production`. Review the package ID `com.peopleops.hrmsattendance` and app listing before first submission. Set up Play Console and Android signing when prompted; then submit with `eas submit --platform android --profile production`.

The project currently targets Expo SDK 58 and has preview/APK and production/AAB EAS profiles in `Mobile/eas.json`. Test sign-in, dashboard loading, camera permission/selfie capture, GPS permission/geofence, attendance, and history on physical Android devices before distributing the production bundle.

## Password recovery redirects

Set the Supabase Auth Site URL to `https://hrms-bmhx.vercel.app`. Add these exact URLs under **Authentication → URL Configuration → Redirect URLs**:

- `https://hrms-bmhx.vercel.app/reset-password` for Admin/HR web recovery
- `hrmsattendance://reset-password` for employee recovery from the Android app

The Android recovery link opens the installed HRMS app. Changing the Expo scheme requires building and distributing a new APK. Employees must open the recovery email on the phone where that APK is installed, then return to the sign-in screen and use the password they set.

## Threshold and liveness

Set `FACE_MATCH_THRESHOLD` only after testing genuine and non-matching employee image pairs for the deployed model version and capture conditions. The API reports `status: ready` only when both model files are present and a valid threshold is configured. Image matching does not provide liveness detection; the API reports `liveness: not_implemented`.

## Alternative container host

If Vercel does not enable the Container runtime for this project or its deployment fails, use the Render Blueprint in `render.yaml` instead. That alternative creates a paid 1 CPU / 2 GB service; review Render's current price before applying it. If using Render, change the website project's `FACE_API_URL` to the Render service base URL.

## Company accounts and attendance rollout

The company-account release requires `supabase/migrations/202611280001_company_accounts_attendance.sql` before its web/API code can serve requests. Run the migration in a staging project first, then coordinate production migration and web deployment during a maintenance window. Keep the previous database backup. Reverting only the website after this migration restores queries that do not understand company ownership, so use a coordinated database/application rollback.

The migration preserves employees, face templates, photos and attendance. Each existing Admin receives one company. Employees created by that Admin are assigned to it. A sole company can inherit the existing shared settings and HR accounts. With several companies, ambiguous HR/accounts/settings stay unassigned and fail closed until their owner is identified. Existing employee records are never deleted. The Admin can set a company name and employee login code on the overview page. Company codes must be unique. Public employee IDs may repeat between companies; the face service continues using a globally unique internal key, preserving existing enrollments.

Set Supabase Auth's minimum password length to 8 and select the required-character rules appropriate for the requested numeric-password workflow. If leaked-password protection is enabled, known exposed choices such as common number sequences may still be rejected. Auth rejects any password that violates the project policy and the form displays that error. Never store a second readable password copy. See [Supabase password security](https://supabase.com/docs/guides/auth/password-security).

Admin and HR employee forms accept a chosen password and confirmation. The Manage sign-in form replaces an employee password, disables sign-in, or enables it with a new password. Admin controls HR's `hr_manage_employee_accounts` permission. Passwords appear only while entering them and are cleared after success or sign-out. Account activity records the actor, target, action, and outcome, without password values. A `STARTED` event needs review after an interrupted operation; an active change prevents another simultaneous password operation for that employee. Check the employee's actual Auth/profile state before resolving an interrupted event in SQL.

New companies are provisioned by running `node Web/scripts/create-company-admin.mjs` with the server Supabase URL/secret and environment variables `HRMS_COMPANY_NAME`, `HRMS_COMPANY_CODE`, `HRMS_ADMIN_EMAIL`, `HRMS_ADMIN_PASSWORD`. Supply the password securely through the environment and clear it afterward. The script creates the company, its one Admin and HR settings. Each Supabase email identifies one account; employee-ID login is company code + employee ID + password. Email login remains available for existing employee accounts.

The new Android version has one Mark attendance action. The server verifies the employee's face and classifies an accurate GPS fix as `IN_OFFICE` or `OUT_OF_OFFICE`; a reading whose accuracy overlaps the office boundary requires a retry. On-duty approval remains a distinct `ON_DUTY` type. The API stores the submitted selfie and coordinates with the classification. Web attendance and CSV can filter by these types. Old attendance retains its initial type; the migration does not guess which historic office entries originated from old on-duty approvals. The new app submits a location timestamp; the server rejects stale timestamps. Legacy APKs without that field keep their previous check-in compatibility, store a null capture timestamp, and require an update to allow outside-office submissions.

Apply the schema and deploy web first. Build a new APK from the company-account source afterward. Validate on a physical Android phone with consented test accounts in two staging companies before distributing it. The face API needs no model change because internal enrollment IDs remain globally unique.

Local checks use dummy data and do not call hosted Auth, storage, or the face service:

```powershell
cd Web
node scripts/check-account-management.cjs
node scripts/check-attendance-route.cjs
npm run build
```

For the database regression check, install `@electric-sql/pglite` in a temporary tooling directory, then run `node Web/scripts/check-company-migration.mjs <absolute-path-to-pglite/dist/index.js>`. It executes the baseline and company migration in a local PostgreSQL-compatible runtime. Only the baseline's vector column and unrelated biometric RPCs are substituted because this runtime lacks pgvector. It checks company RLS, existing data preservation, duplicate display IDs, disabled access, company write guards, duty approval and login rate limiting. Hosted Supabase Auth password policy, actual face accuracy and physical-device GPS still require staging verification.

## Website refresh, time and reporting

The web reliability update uses the existing company migration above; no additional migration or environment variable is required. Web sign-in, sign-out, recovery initiation and password changes use the same-origin `/api/session` endpoint, which sets the Supabase SSR cookies. The existing password recovery redirect configuration still applies.

Attendance dates, displayed timestamps, daily counts and monthly CSV exports use `Asia/Kolkata` (IST). The API assigns a check-in timestamp and its business date together after storing the submitted selfie. Deployments in another region do not change the attendance day. Companies in other time zones need a separate company time-zone feature before rollout there.

The workspace restores its tab, attendance month, type and page from the URL on refresh. It refreshes every 30 seconds while visible and on returning to the tab or reconnecting. The updated-at status reports the last successful server read. A temporary outage retains that snapshot with an error; expired sessions return to sign-in. Unsaved form values remain during background refresh and trigger a browser leave warning. Passwords and drafts are not persisted in browser storage.

Employee, HR, request, audit and attendance lists use 100-row pages. Summary totals are counted separately from the visible page. CSV export downloads every page for the chosen month and type with a fixed creation-time cutoff, so new check-ins during export do not shift the result. This cutoff is not a database transaction snapshot: deleting or editing existing records during export can still change the result. Submitted selfies open in an authorized private viewer, including retry and missing-photo states for older records.

The build embeds its commit identifier automatically. An already-open workspace displays an update prompt and blocks writes if it receives data from a newer release. Save confirmations are distinct from refresh failures after a successful write; users should refresh records before retrying an unconfirmed submission.

Additional isolated checks from `Web/`:

```powershell
node scripts/check-web-reporting.cjs
node scripts/check-web-session.cjs
node scripts/check-web-dashboard.cjs
node scripts/check-web-refresh.cjs <absolute-path-to-jsdom/lib/api.js>
npm run build
```

Install `jsdom` in a separate temporary tooling directory to run the React workspace check. These checks exercise real route/component code with isolated service fixtures, including stale responses, duplicate submissions, session cookies, outage handling, pagination, midnight boundaries and complete CSV reports. They do not replace a signed-in production check with consented accounts and physical devices.
