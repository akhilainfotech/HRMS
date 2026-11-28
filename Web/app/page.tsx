"use client";

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import "./location.css";
import type { DashboardData, Employee, Role } from "@/lib/types";
import { CheckInPhoto } from "./check-in-photo";
import { PasswordFields } from "./password-fields";
import { businessDate, monthRange, formatBusinessDate, formatBusinessTime, formatBusinessDateTime, csvCell } from "@/lib/business-time";
import { fetchWithTimeout, requestJson, RequestError } from "@/lib/http";

const empty: DashboardData = {
  permissions: { hr_add_employee: true, hr_manage_employee_accounts: true, hr_geotag_monitor: true, hr_od_approvals: true, hr_monthly_download: true },
  office: { name: "", lat: 0, lng: 0, allowedRadiusMeters: 250 }, attendance: [], requests: [], employees: [], hrUsers: [],
};
const labels: Record<string, string> = {
  hr_manage_employee_accounts: "Manage employee sign-in",
  hr_add_employee: "Employee onboarding", hr_geotag_monitor: "Attendance monitor",
  hr_od_approvals: "On-duty approvals", hr_monthly_download: "Monthly CSV export",
};

type DashboardSnapshot = DashboardData & { role: Role };
const recordTabs = ["attendance", "requests", "reports", "accountActivity", "employees", "hrUsers"];
function pageMeta(snapshot: DashboardData, tab: string) {
  if (tab === "requests") return snapshot.requestsMeta;
  if (tab === "accountActivity") return snapshot.accountEventsMeta;
  if (tab === "employees") return snapshot.employeesMeta;
  if (tab === "hrUsers") return snapshot.hrUsersMeta;
  return snapshot.attendanceMeta;
}
const modeLabels: Record<string, string> = { IN_OFFICE_GEOTAG: "In office", OUT_OF_OFFICE: "Out of office", ON_DUTY_OUT_OF_GEOTAG: "Approved on-duty" };
function workspaceTabs(role: Role | null, permissions: DashboardData["permissions"]) {
  return [
    ["overview", "Overview", true], ["attendance", "Attendance", permissions.hr_geotag_monitor],
    ["requests", "On-duty requests", permissions.hr_od_approvals], ["employees", "Employees", permissions.hr_add_employee || permissions.hr_manage_employee_accounts],
    ["reports", "Monthly report", permissions.hr_monthly_download], ["hrUsers", "HR accounts", role === "ADMIN"], ["accountActivity", "Account activity", role === "ADMIN"],
  ].filter(([, , enabled]) => role === "ADMIN" || enabled) as [string, string, boolean][];
}

export default function Home() {
  const [role, setRole] = useState<Role | null>(null);
  const [data, setData] = useState<DashboardData>(empty);
  const [message, updateMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"info" | "error" | "success">("info");
  function setMessage(text: string, tone: "info" | "error" | "success" = "info") { updateMessage(text); setMessageTone(tone); }
  const [bootstrapping, setBootstrapping] = useState(true);
  const [workspaceFailure, setWorkspaceFailure] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const exportAbort = useRef<AbortController | null>(null);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportBusy, setExportBusy] = useState(false);
  const [attendanceMonth, setAttendanceMonth] = useState(() => businessDate().slice(0, 7));
  const [attendancePage, setAttendancePage] = useState(1);
  const [employee, setEmployee] = useState({ id: "", name: "", department: "", designation: "", email: "" });
  const [hrUser, setHrUser] = useState({ id: "HR001", name: "", department: "", email: "" });
  const [employeePassword, setEmployeePassword] = useState("");
  const [employeePasswordConfirmation, setEmployeePasswordConfirmation] = useState("");
  const [hrPassword, setHrPassword] = useState("");
  const [hrPasswordConfirmation, setHrPasswordConfirmation] = useState("");
  const [managedEmployee, setManagedEmployee] = useState<Employee | null>(null);
  const [managedPassword, setManagedPassword] = useState("");
  const [managedConfirmation, setManagedConfirmation] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [companyCode, setCompanyCode] = useState("");
  const [attendanceFilter, setAttendanceFilter] = useState("ALL");
  const [employeePhoto, setEmployeePhoto] = useState<File | null>(null);
  const [faceConsent, setFaceConsent] = useState(false);
  const [employeeBusy, setEmployeeBusy] = useState(false);
  const [employeeFeedback, setEmployeeFeedback] = useState<{ kind: "working" | "success" | "error"; text: string } | null>(null);
  const [hrCreateBusy, setHrCreateBusy] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [tab, setTab] = useState("overview");
  const [recordsStatus, setRecordsStatus] = useState<"idle" | "loading" | "error">("idle");
  const recordsRequest = useRef(0);
  const readAbort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const writeLock = useRef(false);
  const workspace = useRef<string | null>(null);
  const dataRef = useRef(data);
  const roleRef = useRef(role);
  const tabRef = useRef(tab);
  const viewRef = useRef({ month: attendanceMonth, page: attendancePage, mode: attendanceFilter });
  const dirtyRef = useRef(false);
  const officeDirtyRef = useRef(false);
  const companyDirtyRef = useRef(false);
  dataRef.current = data;
  roleRef.current = role;
  tabRef.current = tab;
  const [office, setOffice] = useState(empty.office);
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoMessage, setGeoMessage] = useState("");
  const [officeMapInput, setOfficeMapInput] = useState("");
  const [mapBusy, setMapBusy] = useState(false);
  const stopLocationCapture = useRef<(() => void) | null>(null);
  const [approximateOfficePoint, setApproximateOfficePoint] = useState<{ lat: number; lng: number } | null>(null);
  const [savedOfficeName, setSavedOfficeName] = useState<string | null>(null);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);

  function queryForView() {
    return new URLSearchParams({ month: viewRef.current.month, page: String(viewRef.current.page), mode: viewRef.current.mode }).toString();
  }

  function clearWorkspace() {
    recordsRequest.current++;
    readAbort.current?.abort(); exportAbort.current?.abort();
    stopLocationCapture.current?.();
    workspace.current = null;
    roleRef.current = null;
    dataRef.current = empty;
    setRole(null); setData(empty); setOffice(empty.office);
    setEmployee({ id: "", name: "", department: "", designation: "", email: "" });
    setHrUser({ id: "HR001", name: "", department: "", email: "" });
    setEmployeePhoto(null); setFaceConsent(false); setEmployeeFeedback(null);
    setEmployeePassword(""); setEmployeePasswordConfirmation(""); setHrPassword(""); setHrPasswordConfirmation("");
    setManagedEmployee(null); setManagedPassword(""); setManagedConfirmation("");
    setNewPassword(""); setConfirmPassword(""); setSecurityOpen(false);
    setGeoMessage(""); setOfficeMapInput(""); setSavedOfficeName(null); setCompanyName(""); setCompanyCode("");
    setRefreshing(false); setRefreshError(""); setRecordsStatus("idle"); setBootstrapping(false); setWorkspaceFailure("");
  }

  function applySnapshot(snapshot: DashboardSnapshot, resetDrafts = false) {
    if (!mounted.current) return;
    const key = `${snapshot.company?.id}:${snapshot.accountId}`;
    const changedAccount = workspace.current !== key;
    if (changedAccount) {
      setManagedEmployee(null); setManagedPassword(""); setManagedConfirmation("");
      setEmployee({ id: "", name: "", department: "", designation: "", email: "" });
      setHrUser({ id: "HR001", name: "", department: "", email: "" });
      setEmployeePassword(""); setEmployeePasswordConfirmation(""); setHrPassword(""); setHrPasswordConfirmation("");
      setEmployeePhoto(null); setFaceConsent(false); setEmployeeFeedback(null);
    }
    workspace.current = key;
    dataRef.current = snapshot;
    roleRef.current = snapshot.role;
    setData(snapshot); setRole(snapshot.role);
    if (changedAccount || resetDrafts || !officeDirtyRef.current) setOffice(snapshot.office);
    if (changedAccount || resetDrafts || !companyDirtyRef.current) { setCompanyName(snapshot.company?.name ?? ""); setCompanyCode(snapshot.company?.code ?? ""); }
    if (changedAccount) { setSavedOfficeName(null); setGeoMessage(""); }
    const permitted = workspaceTabs(snapshot.role, snapshot.permissions);
    if (!permitted.some(([id]) => id === tabRef.current)) {
      tabRef.current = "overview"; setTab("overview");
      window.history.replaceState(null, "", `${window.location.pathname}?${queryForView()}#overview`);
    }
    setRefreshError(""); setWorkspaceFailure(""); setRecordsStatus("idle");
  }

  async function refresh(options: { initial?: boolean; silent?: boolean; afterWrite?: boolean } = {}) {
    if (writeLock.current && !options.afterWrite) return false;
    if (!options.initial && !roleRef.current) return false;
    const requestId = ++recordsRequest.current;
    readAbort.current?.abort();
    const controller = new AbortController();
    readAbort.current = controller;
    setRefreshing(true);
    if (!options.silent && recordTabs.includes(tabRef.current)) setRecordsStatus("loading");
    try {
      let snapshot = await requestJson<DashboardSnapshot>(`/api/dashboard?${queryForView()}`, { signal: controller.signal });
      if (!mounted.current || requestId !== recordsRequest.current) return false;
      const meta = pageMeta(snapshot, tabRef.current);
      const lastPage = Math.max(1, Math.ceil((meta?.total ?? 0) / (meta?.pageSize ?? 100)));
      if (recordTabs.includes(tabRef.current) && viewRef.current.page > lastPage) {
        viewRef.current.page = lastPage; setAttendancePage(lastPage);
        window.history.replaceState(null, "", `${window.location.pathname}?${queryForView()}#${tabRef.current}`);
        snapshot = await requestJson<DashboardSnapshot>(`/api/dashboard?${queryForView()}`, { signal: controller.signal });
      }
      if (!mounted.current || requestId !== recordsRequest.current) return false;
      applySnapshot(snapshot);
      return true;
    } catch (error) {
      if (!mounted.current || requestId !== recordsRequest.current) return false;
      if (error instanceof RequestError && [401, 403].includes(error.status)) {
        clearWorkspace();
        if (!options.initial || error.status !== 401) setMessage(error.message, "error");
      } else {
        const text = error instanceof Error ? error.message : "Could not refresh the workspace.";
        if (roleRef.current) { setRefreshError(text); if (!options.silent) setRecordsStatus("error"); }
        else setWorkspaceFailure(text);
      }
      return false;
    } finally {
      if (mounted.current && requestId === recordsRequest.current) { setRefreshing(false); setBootstrapping(false); }
    }
  }

  useEffect(() => {
    mounted.current = true;
    function restoreView() {
      const params = new URLSearchParams(window.location.search);
      const month = params.get("month") ?? businessDate().slice(0, 7);
      try { monthRange(month); viewRef.current.month = month; } catch { viewRef.current.month = businessDate().slice(0, 7); }
      const mode = params.get("mode") ?? "ALL";
      viewRef.current.mode = mode === "ALL" || modeLabels[mode] ? mode : "ALL";
      const page = Number(params.get("page") ?? 1);
      viewRef.current.page = Number.isSafeInteger(page) && page > 0 && page <= 1000000 ? page : 1;
      tabRef.current = window.location.hash.slice(1) || "overview";
      setTab(tabRef.current); setAttendanceMonth(viewRef.current.month); setAttendanceFilter(viewRef.current.mode); setAttendancePage(viewRef.current.page);
    }
    restoreView();
    void refresh({ initial: true });
    const reloadVisible = () => { if (document.visibilityState === "visible") void refresh({ silent: true }); };
    const navigate = () => { restoreView(); void refresh(); };
    const confirmLeave = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || writeLock.current) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("focus", reloadVisible);
    window.addEventListener("online", reloadVisible);
    window.addEventListener("popstate", navigate);
    window.addEventListener("hashchange", navigate);
    window.addEventListener("beforeunload", confirmLeave);
    document.addEventListener("visibilitychange", reloadVisible);
    const timer = window.setInterval(reloadVisible, 30000);
    return () => {
      mounted.current = false; recordsRequest.current++; readAbort.current?.abort();
      stopLocationCapture.current?.(); exportAbort.current?.abort(); window.clearInterval(timer);
      window.removeEventListener("focus", reloadVisible); window.removeEventListener("online", reloadVisible);
      window.removeEventListener("popstate", navigate); window.removeEventListener("hashchange", navigate);
      window.removeEventListener("beforeunload", confirmLeave); document.removeEventListener("visibilitychange", reloadVisible);
    };
  }, []);
  const permittedTabs = useMemo(() => workspaceTabs(role, data.permissions), [data.permissions, role]);
  const activeMeta = pageMeta(data, tab);
  const updateAvailable = !!process.env.NEXT_PUBLIC_APP_VERSION && !!data.release && data.release !== process.env.NEXT_PUBLIC_APP_VERSION;
  const recordsMatchView = activeMeta?.page === attendancePage &&
    (!["attendance", "reports"].includes(tab) || (data.attendanceMeta?.month === attendanceMonth && data.attendanceMeta.mode === attendanceFilter));
  const canShowRecords = recordsStatus !== "loading" && recordsMatchView;
  const officeDirty = JSON.stringify(office) !== JSON.stringify(data.office);
  const companyDirty = companyName !== (data.company?.name ?? "") || companyCode !== (data.company?.code ?? "");
  officeDirtyRef.current = officeDirty;
  companyDirtyRef.current = companyDirty;
  dirtyRef.current = !!role && !!(officeDirty || companyDirty || Object.values(employee).some(Boolean) || employeePhoto ||
    hrUser.name || hrUser.email || hrUser.department || hrPassword || employeePassword || managedPassword || newPassword);

  function beginWrite() {
    if (writeLock.current) return false;
    if (updateAvailable) { setMessage("A website update is available. Copy unfinished details and reload before saving.", "info"); return false; }
    if (stopLocationCapture.current) {
      stopLocationCapture.current();
      setGeoMessage("Location capture stopped while saving changes. Capture again when ready.");
    }
    writeLock.current = true; setSaving(true);
    recordsRequest.current++; readAbort.current?.abort(); setRefreshing(false);
    return true;
  }
  function endWrite() { writeLock.current = false; setSaving(false); }

  async function mutate(payload: object, savedMessage = "Saved") {
    if (!beginWrite()) return false;
    setMessage("");
    try {
      const snapshot = await requestJson<DashboardSnapshot>(`/api/dashboard?${queryForView()}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      });
      applySnapshot(snapshot);
      const action = (payload as { action?: string }).action;
      if (action === "office") setOffice(snapshot.office);
      if (action === "company") { setCompanyName(snapshot.company?.name ?? ""); setCompanyCode(snapshot.company?.code ?? ""); }
      setMessage(savedMessage, "success");
      return true;
    } catch (error) {
      if (error instanceof RequestError && error.mutationSaved) {
        const change = payload as { action?: string; office?: DashboardData["office"]; name?: string; code?: string };
        if (change.action === "office" && change.office) {
          const savedOffice = { ...change.office, name: change.office.name.trim() };
          setOffice(savedOffice); setData((current) => ({ ...current, office: savedOffice }));
        }
        if (change.action === "company") {
          const name = change.name!.trim(); const code = change.code!.trim().toUpperCase();
          setCompanyName(name); setCompanyCode(code);
          setData((current) => ({ ...current, company: current.company ? { ...current.company, name, code } : undefined }));
        }
        setMessage(error.message, "info");
        setRefreshError("Your change is saved. Refresh the workspace to load the remaining records.");
        return true;
      }
      if (error instanceof RequestError && [401, 403].includes(error.status)) clearWorkspace();
      setMessage(error instanceof Error ? error.message : "Could not confirm the save. Refresh records before retrying.", "error");
      return false;
    } finally { endWrite(); }
  }

  async function openTab(id: string) {
    stopLocationCapture.current?.();
    tabRef.current = id; setTab(id);
    viewRef.current.page = 1; setAttendancePage(1);
    window.history.pushState(null, "", `${window.location.pathname}?${queryForView()}#${id}`);
    await refresh();
  }

  async function changeAttendanceView(values: Partial<{ month: string; mode: string; page: number }>) {
    viewRef.current = { ...viewRef.current, ...values };
    setAttendanceMonth(viewRef.current.month); setAttendanceFilter(viewRef.current.mode); setAttendancePage(viewRef.current.page);
    window.history.replaceState(null, "", `${window.location.pathname}?${queryForView()}#${tabRef.current}`);
    await refresh();
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (authBusy) return; setAuthBusy(true); setMessage("");
    try {
      await requestJson("/api/session", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sign-in", email: loginEmail, password: loginPassword }) });
      setLoginPassword("");
      await refresh({ initial: true });
    } catch (error) { setMessage(error instanceof Error ? error.message : "Sign-in failed.", "error"); }
    finally { setAuthBusy(false); setBootstrapping(false); }
  }

  async function requestPasswordRecovery() {
    const workEmail = loginEmail.trim().toLowerCase();
    if (!workEmail) { setMessage("Enter your work email first."); return; }
    setRecoveryBusy(true); setMessage("");
    try {
      await requestJson("/api/session", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "recover", email: workEmail }) });
      setMessage("If that account exists, a password reset link was sent to its work email.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not send the reset email. Try again."); }
    finally { setRecoveryBusy(false); }
  }

  async function signOut() {
    if (writeLock.current || authBusy) return;
    setAuthBusy(true);
    try {
      await requestJson("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "sign-out" }) });
      clearWorkspace(); setTab("overview"); tabRef.current = "overview";
      setLoginPassword(""); setMessage("Signed out.", "success");
      window.history.replaceState(null, "", window.location.pathname);
    } catch { setMessage("Could not sign out. Check your connection and retry.", "error"); }
    finally { setAuthBusy(false); }
  }

  async function changeMyPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newPassword.length < 8) { setMessage("Use at least 8 characters for your new password."); return; }
    if (newPassword !== confirmPassword) { setMessage("The passwords do not match."); return; }
    if (!beginWrite()) return;
    setPasswordBusy(true); setMessage("");
    try {
      await requestJson("/api/session", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "password", password: newPassword }) });
      setNewPassword(""); setConfirmPassword(""); setSecurityOpen(false);
      setMessage("Your password has been changed.", "success");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Password change failed.", "error"); }
    finally { setPasswordBusy(false); endWrite(); void refresh({ silent: true }); }
  }

  function openEmployeeAccount(employee: Employee) {
    setManagedEmployee(employee);
    setManagedPassword("");
    setManagedConfirmation("");
    setMessage("");
  }

  async function manageEmployeeAccount(action: "password" | "disable" | "enable") {
    if (!managedEmployee || accountBusy) return;
    if (action !== "disable" && (managedPassword.length < 8 || managedPassword !== managedConfirmation)) {
      setMessage("Enter matching passwords with at least 8 characters.");
      return;
    }
    if (action === "disable" && !window.confirm(`Disable sign-in for ${managedEmployee.name} (${managedEmployee.id})?`)) return;
    if (!beginWrite()) return;
    setAccountBusy(true);
    try {
      const response = await fetchWithTimeout(`/api/employees/${encodeURIComponent(managedEmployee.id)}/reset-password`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, password: managedPassword }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not update employee sign-in.");
      setManagedEmployee(null); setManagedPassword(""); setManagedConfirmation("");
      setMessage(result.message, "success");
      await refresh({ afterWrite: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update employee sign-in.", "error");
      await refresh({ afterWrite: true });
    } finally { setAccountBusy(false); endWrite(); }
  }

  async function addEmployee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    if (employeePassword !== employeePasswordConfirmation) { setEmployeeFeedback({ kind: "error", text: "The passwords do not match." }); return; }
    if (!employeePhoto) { setEmployeeFeedback({ kind: "error", text: "Choose the employee’s face photo first." }); return; }
    if (!beginWrite()) return;
    setEmployeeBusy(true);
    setEmployeeFeedback({ kind: "working", text: "Saving employee details, enrolling the photo, and linking the sign-in…" });
    try {
      const form = new FormData();
      form.append("password", employeePassword);
      form.append("employeeId", employee.id); form.append("fullName", employee.name); form.append("department", employee.department);
      form.append("designation", employee.designation); form.append("workEmail", employee.email); form.append("faceConsent", String(faceConsent)); form.append("photo", employeePhoto);
      const response = await fetchWithTimeout("/api/employees", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) { setEmployeeFeedback({ kind: "error", text: result.error ?? "Employee setup failed. The employee was not added." }); return; }
      setEmployeeFeedback({ kind: "success", text: `Employee ${result.employeeId} created. Sign in using the company code, employee ID, and password you entered.` });
      setEmployeePassword(""); setEmployeePasswordConfirmation("");
      setEmployee({ id: "", name: "", department: "", designation: "", email: "" }); setEmployeePhoto(null); setFaceConsent(false);
      await refresh({ afterWrite: true });
    } catch (error) {
      setEmployeeFeedback({ kind: "error", text: `${error instanceof Error ? error.message : "The save could not be confirmed."} Refresh the employee list before retrying; the form details are still here.` });
    } finally {
      setEmployeeBusy(false); endWrite();
    }
  }

  async function addHrUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setMessage("");
    if (hrPassword !== hrPasswordConfirmation) { setMessage("The passwords do not match."); return; }
    if (!beginWrite()) return;
    setHrCreateBusy(true);
    try {
      const response = await fetchWithTimeout("/api/hr", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: hrPassword, hrId: hrUser.id, fullName: hrUser.name, department: hrUser.department, workEmail: hrUser.email }) });
      const result = await response.json();
      if (!response.ok) { setMessage(result.error ?? "HR account could not be created.", "error"); return; }
      setMessage(`HR account ${result.hrId} created with the password you entered.`, "success");
      setHrPassword(""); setHrPasswordConfirmation("");
      setHrUser({ id: "", name: "", department: "", email: "" });
      await refresh({ afterWrite: true });
    } catch (error) {
      setMessage(`${error instanceof Error ? error.message : "The save could not be confirmed."} Refresh the HR accounts before retrying.`, "error");
    } finally {
      setHrCreateBusy(false); endWrite();
    }
  }

  async function saveOffice(candidate: DashboardData["office"]) {
    if (writeLock.current) return;
    setGeoBusy(true);
    setSavedOfficeName(null);
    setGeoMessage("Saving office geofence…");
    try {
      const saved = await mutate({ action: "office", office: candidate }, "Office geofence saved.");
      setGeoMessage(saved ? "Office geofence saved." : "Could not confirm the save. Check the dashboard message and retry.");
      if (saved) setSavedOfficeName(candidate.name.trim());
    } finally {
      setGeoBusy(false);
    }
  }

  async function useOfficeMapPoint() {
    if (writeLock.current) return;
    stopLocationCapture.current?.();
    const workspaceKey = workspace.current;
    let coordinateText = officeMapInput.trim();
    if (coordinateText.startsWith("https://maps.app.goo.gl/")) {
      setMapBusy(true);
      setGeoMessage("Opening Google Maps pin…");
      try {
        const response = await fetchWithTimeout("/api/office-map-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: coordinateText }),
        });
        const result = await response.json();
        if (workspace.current !== workspaceKey) return;
        if (!response.ok) throw new Error(result.error);
        coordinateText = result.url;
      } catch (error) {
        setGeoMessage(error instanceof Error ? error.message : "Could not open the map pin.");
        return;
      } finally {
        setMapBusy(false);
      }
    }
    if (/^https?:\/\//i.test(coordinateText)) {
      try {
        const link = new URL(coordinateText);
        const marker = link.pathname.match(/!3d(-?[\d.]+)!4d(-?[\d.]+)/);
        coordinateText = marker ? `${marker[1]},${marker[2]}` : link.searchParams.get("query") ?? link.searchParams.get("q") ?? "";
      } catch {
        coordinateText = "";
      }
    }
    const pair = coordinateText.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    const lat = Number(pair?.[1]);
    const lng = Number(pair?.[2]);
    if (!pair || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
      setGeoMessage("Paste the latitude and longitude from the exact map pin. Short share links and map views without pin coordinates need to be opened first.");
      return;
    }
    setMessage("");
    setSavedOfficeName(null);
    setOffice((current) => ({ ...current, lat, lng, accuracyMeters: undefined, capturedAt: undefined }));
    setGeoMessage("Office pin loaded. Check the point and radius, then select Save geofence.");
  }

  function useCurrentLocation() {
    if (writeLock.current) return;
    stopLocationCapture.current?.();
    if (!office.name.trim()) { setGeoMessage("Enter the office name before capturing its location."); return; }
    if (!navigator.geolocation) { setGeoMessage("This browser does not provide geolocation."); return; }
    setMessage("");
    setApproximateOfficePoint(null);
    setGeoBusy(true); setGeoMessage("Checking location for up to 15 seconds…");
    let bestFix: GeolocationPosition | null = null;
    let finished = false;
    let watchId: number | undefined;
    let deadline: number | undefined;

    const stop = () => {
      if (finished) return;
      finished = true;
      stopLocationCapture.current = null;
      if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
      if (deadline !== undefined) window.clearTimeout(deadline);
      setGeoBusy(false);
    };
    const acceptFix = (fix: GeolocationPosition) => {
      const accuracyMeters = fix.coords.accuracy;
      if (!Number.isFinite(accuracyMeters) || accuracyMeters > 50) {
        stop();
        setGeoMessage(`GPS accuracy is ±${Math.ceil(accuracyMeters)} m, too imprecise to set the office. Use a phone with GPS near the office or enter coordinates verified by your facilities team.`);
        return;
      }
      const updatedOffice = { ...office, lat: fix.coords.latitude, lng: fix.coords.longitude, accuracyMeters, capturedAt: new Date(fix.timestamp).toISOString() };
      setOffice(updatedOffice);
      stop();
      void saveOffice(updatedOffice);
    };

    stopLocationCapture.current = stop;
    watchId = navigator.geolocation.watchPosition(
      (fix) => {
        if (finished) return;
        if (!bestFix || fix.coords.accuracy < bestFix.coords.accuracy) bestFix = fix;
        if (fix.coords.accuracy >= 0 && fix.coords.accuracy <= 50) { acceptFix(fix); return; }
        setApproximateOfficePoint({ lat: bestFix.coords.latitude, lng: bestFix.coords.longitude });
        setGeoMessage(`Improving GPS accuracy… best fix so far is ±${Math.ceil(bestFix.coords.accuracy)} m; the office pin has not been changed yet.`);
      },
      (error) => {
        if (finished) return;
        stop();
        setGeoMessage(error.code === error.PERMISSION_DENIED
          ? "Location permission was denied. Allow precise location in the browser and try again."
          : "Could not get a GPS fix. Try on an Android phone outdoors or enter verified coordinates manually.");
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
    deadline = window.setTimeout(() => {
      if (finished) return;
      if (bestFix && bestFix.coords.accuracy <= 50) acceptFix(bestFix);
      else {
        const accuracy = bestFix ? Math.ceil(bestFix.coords.accuracy) : null;
        stop();
        setGeoMessage(accuracy === null
          ? "No GPS fix arrived. Allow precise location, enable device location services, and retry near the office."
          : `GPS accuracy is ±${accuracy} m, too imprecise to set the office. Use a phone with GPS near the office or enter coordinates verified by your facilities team.`);
      }
    }, 15000);
  }

  async function exportCsv() {
    if (exportBusy || saving || recordsStatus !== "idle") return;
    setExportBusy(true); setExportProgress(0);
    const month = attendanceMonth;
    const mode = attendanceFilter;
    const workspaceKey = workspace.current;
    const controller = new AbortController();
    exportAbort.current = controller;
    const rows: unknown[][] = [["Employee ID", "Name", "Attendance date (IST)", "Check-in time (IST)", "Type", "Location", "Latitude", "Longitude", "Accuracy (m)"]];
    try {
      let page = 1;
      let total = Infinity;
      let asOf = "";
      while ((page - 1) * 100 < total) {
        if (workspace.current !== workspaceKey) { controller.abort(); return; }
        const params = new URLSearchParams({ month, mode, page: String(page) });
        if (asOf) params.set("asOf", asOf);
        const report = await requestJson<{ records: DashboardData["attendance"]; total: number; asOf: string }>(`/api/attendance?${params}`, { signal: controller.signal });
        total = report.total; asOf = report.asOf;
        if (!report.records.length) break;
        rows.push(...report.records.map((r) => [r.employeeId, r.employeeName, r.attendanceDate ?? businessDate(r.occurredAt),
          formatBusinessTime(r.occurredAt), modeLabels[r.mode], r.locationLabel, r.latitude, r.longitude, r.accuracyMeters]));
        setExportProgress(rows.length - 1);
        page++;
      }
      if (workspace.current !== workspaceKey) return;
      const csv = "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url; link.download = `attendance-${month}.csv`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(`Downloaded ${rows.length - 1} attendance records for ${month} (IST).`, "success");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not export attendance. Retry downloading.", error instanceof Error && error.name === "AbortError" ? "info" : "error");
    } finally { setExportBusy(false); exportAbort.current = null; }
  }

  if (bootstrapping) return <main className="auth-shell"><section className="auth-card" role="status">
    <span className="brand-mark">H</span><h1>Loading your workspace…</h1><p>Restoring your sign-in and saved company settings.</p>
  </section></main>;
  if (!role && workspaceFailure) return <main className="auth-shell"><section className="auth-card" role="alert">
    <span className="brand-mark">H</span><h1>Workspace unavailable</h1><p>{workspaceFailure}</p>
    <button className="primary" disabled={refreshing} onClick={() => void refresh({ initial: true })}>{refreshing ? "Retrying…" : "Retry loading"}</button>
  </section></main>;

  if (!role) return <main className="auth-shell"><form className="auth-card" onSubmit={(event) => void signIn(event)}>
    <span className="brand-mark">H</span><p className="eyebrow">HRMS SECURE ACCESS</p><h1>Admin and HR sign in</h1><p>Use the account created by your HRMS administrator.</p>
    {message && <p className="auth-error">{message}</p>}
    <label>Work email<input required type="email" autoComplete="username" disabled={authBusy} value={loginEmail} onChange={(event) => setLoginEmail(event.target.value)}/></label>
    <label>Password<input required type="password" autoComplete="current-password" disabled={authBusy} value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)}/></label>
    <button className="primary" type="submit" disabled={authBusy}>{authBusy ? "Signing in…" : "Sign in"}</button>
    <button className="recovery-link" type="button" onClick={() => void requestPasswordRecovery()} disabled={recoveryBusy || authBusy}>{recoveryBusy ? "Sending reset link…" : "Forgot password?"}</button>
  </form></main>;

  return <main className="shell">
    <aside className="sidebar"><div className="brand"><span className="brand-mark">H</span><div><strong>{data.company?.name ?? "HRMS"}</strong><small>ATTENDANCE</small></div></div>
      <p className="nav-label">WORKSPACE</p>{permittedTabs.map(([id, label]) => <button className={`nav-item ${tab === id ? "active" : ""}`} key={id} onClick={() => void openTab(id)}>{label}</button>)}
      <div className="sidebar-bottom"><span className="dot"/>Authenticated workspace</div>
    </aside>
    <section className="main-area"><header className="topbar"><div><span className="eyebrow">HRMS / {role}</span><h1>{data.company?.name ?? (role === "ADMIN" ? "Admin console" : "HR workspace")}</h1></div><div className="account-actions"><button className="secondary-button" onClick={() => setSecurityOpen((open) => !open)}>{securityOpen ? "Close password settings" : "Change my password"}</button><button className="signout-button" disabled={authBusy || saving} onClick={() => void signOut()}>{authBusy ? "Signing out…" : "Sign out"}</button></div></header>
      {securityOpen && <form className="card password-card" onSubmit={(event) => void changeMyPassword(event)}><div><h3>Change your password</h3><p>Choose a new password for your sign-in.</p></div><div className="form-grid"><label>New password<input required minLength={8} type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)}/></label><label>Confirm new password<input required minLength={8} type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)}/></label><button className="primary wide" type="submit" disabled={passwordBusy}>{passwordBusy ? "Updating…" : "Update my password"}</button></div></form>}
      <div className="workspace-status">
        <span>{saving ? "Saving changes…" : refreshing ? "Refreshing…" : data.asOf ? `Updated ${formatBusinessDateTime(data.asOf)}` : "Workspace loaded"} · All times IST</span>
        <button className="secondary-button" disabled={refreshing || saving} onClick={() => void refresh()}>Refresh workspace</button>
      </div>
      {updateAvailable && <div className="notice notice-info" role="status">A website update is available. Copy unfinished details before reloading. <button className="secondary-button" onClick={() => window.location.reload()}>Reload update</button></div>}
      {refreshError && <div className="notice notice-error" role="alert">{refreshError} The last successfully loaded workspace is retained. <button className="recovery-link" disabled={refreshing || saving} onClick={() => void refresh()}>Retry</button></div>}
      {message && <p className={`notice notice-${messageTone}`} role={messageTone === "error" ? "alert" : "status"}>{message}</p>}
      {role === "ADMIN" && tab === "overview" && <form className="card form-grid company-settings" onSubmit={(e) => {
        e.preventDefault(); void mutate({ action: "company", name: companyName, code: companyCode }, "Company settings saved.");
      }}>
        <label>Company name<input required maxLength={120} disabled={saving} value={companyName} onChange={(e) => setCompanyName(e.target.value)}/></label>
        <label>Company code for employee login<input required minLength={3} maxLength={40} disabled={saving} value={companyCode} onChange={(e) => setCompanyCode(e.target.value.toUpperCase())}/></label>
        <button className="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save company settings"}</button>
      </form>}
      {role === "ADMIN" && tab === "overview" && <><div className="welcome"><div><p className="eyebrow">ADMINISTRATION</p><h2>Attendance control center</h2><p>Configure the office geofence and choose which tools HR can access.</p></div><span className="welcome-icon">⌖</span></div>
        <div className="stats"><Stat label="Employees" value={data.summary?.employees ?? data.employees.length}/><Stat label="Present today" value={data.summary?.presentToday ?? 0}/><Stat label="Pending requests" value={data.summary?.pendingRequests ?? data.requests.filter((r) => r.status === "PENDING").length}/></div>
        <div className="columns"><section className="card"><div className="card-head"><div><h3>HR access</h3><p>Choose which HR workspace sections are available.</p></div><span className="tag">ROLE SETTINGS</span></div><div className="permission-list">{Object.entries(data.permissions).map(([key, value]) => <label className="permission" key={key}><span><strong>{labels[key]}</strong><small>HR access to this module</small></span><input type="checkbox" disabled={saving} checked={value} onChange={(e) => void mutate({ action: "permissions", permissions: { ...data.permissions, [key]: e.target.checked } })}/></label>)}</div></section>
        <section className="card"><div className="card-head"><div><h3>Office geofence</h3><p>Capture and save a precise office location, or enter verified coordinates.</p></div><span className="tag green">LOCATION</span></div>
          <p className="geo-message">{data.office.name
            ? `Saved office: ${data.office.name} (${data.office.lat.toFixed(6)}, ${data.office.lng.toFixed(6)})`
            : "No office geofence is saved yet."}</p>
          <button className="secondary-button wide" type="button" disabled={geoBusy || mapBusy || saving} onClick={useCurrentLocation}>Capture and save current location</button>
          <div className="form-grid">
            <label className="wide">Office map pin or coordinates
              <input value={officeMapInput} disabled={saving || mapBusy} onChange={(event) => setOfficeMapInput(event.target.value)} placeholder="Paste a map pin URL or latitude, longitude"/>
            </label>
            <button className="secondary-button wide" type="button" disabled={saving || mapBusy || (geoBusy && !stopLocationCapture.current) || !officeMapInput.trim()} onClick={useOfficeMapPoint}>{mapBusy ? "Opening map pin…" : "Use map pin"}</button>
          </div>
          {geoMessage && <p className="geo-message" role={savedOfficeName ? undefined : "status"}>{geoMessage}</p>}
          {approximateOfficePoint && !geoBusy && <p className="geo-message">
            <a target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${approximateOfficePoint.lat}&mlon=${approximateOfficePoint.lng}#map=18/${approximateOfficePoint.lat}/${approximateOfficePoint.lng}`}>View approximate location on the map</a>. Find and verify the actual office point, then enter its coordinates below.
          </p>}
          {savedOfficeName && <aside className="office-save-toast">
            <div role="status">
              <strong>Office geofence saved</strong>
              <p>The attendance location for {savedOfficeName} is saved.</p>
            </div>
            <button className="signout-button" type="button" onClick={() => setSavedOfficeName(null)}>Dismiss</button>
          </aside>}
          {office.accuracyMeters !== undefined && <p className="geo-message">Last GPS fix: ±{office.accuracyMeters} m accuracy{office.capturedAt ? ` · ${formatBusinessDateTime(office.capturedAt)}` : ""}</p>}
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); if (geoBusy || saving) return; if (office.lat === 0 && office.lng === 0) { setMessage("The office coordinates are still 0, 0. Capture the actual office location or enter its verified coordinates before saving."); return; } void saveOffice(office); }}><label className="wide">Office name<input required disabled={geoBusy || saving} value={office.name} onChange={(e) => setOffice({ ...office, name: e.target.value })}/></label><label>Latitude<input required type="number" min="-90" max="90" step="any" disabled={geoBusy || saving} value={office.lat} onChange={(e) => setOffice({ ...office, lat: Number(e.target.value), accuracyMeters: undefined, capturedAt: undefined })}/></label><label>Longitude<input required type="number" min="-180" max="180" step="any" disabled={geoBusy || saving} value={office.lng} onChange={(e) => setOffice({ ...office, lng: Number(e.target.value), accuracyMeters: undefined, capturedAt: undefined })}/></label><label className="wide">Radius in meters<input required min="25" max="5000" type="number" disabled={geoBusy || saving} value={office.allowedRadiusMeters} onChange={(e) => setOffice({ ...office, allowedRadiusMeters: Number(e.target.value) })}/></label><button className="primary wide" type="submit" disabled={geoBusy || saving}>Save geofence</button></form>
          {office.lat !== 0 && office.lng !== 0 && <a className="map-link" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${office.lat}&mlon=${office.lng}#map=18/${office.lat}/${office.lng}`}>View this point on OpenStreetMap ↗</a>}
        </section></div></>}
      {(role === "HR" || tab !== "overview") && <section className="card content-card"><div className="card-head"><div><h2>{permittedTabs.find(([id]) => id === tab)?.[1] ?? "HR workspace"}</h2><p>Employee attendance and on-duty workflow.</p></div>{tab === "reports" && <button className="primary" disabled={exportBusy || saving || refreshing || recordsStatus !== "idle"} onClick={() => void exportCsv()}>{exportBusy ? `Preparing ${exportProgress} records…` : "Download CSV"}</button>}{tab === "reports" && exportBusy && <button type="button" className="secondary-button" onClick={() => exportAbort.current?.abort()}>Cancel download</button>}</div>
        {tab === "accountActivity" && role === "ADMIN" && canShowRecords && <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Changed by</th><th>Account</th><th>Action</th><th>Result</th></tr></thead>
          <tbody>{!data.accountEvents?.length && <tr><td colSpan={5} className="empty">No account changes recorded yet.</td></tr>}{data.accountEvents?.map((event) => <tr key={event.id}>
            <td>{formatBusinessDateTime(event.occurredAt)}</td><td>{event.actor}</td><td>{event.target}</td>
            <td>{event.action.replaceAll("_", " ").toLowerCase()}</td><td>{event.outcome === "STARTED" ? "Needs review" : event.outcome.toLowerCase()}</td>
          </tr>)}</tbody>
        </table></div>}
        {tab === "overview" && <div className="stats"><Stat label="Employees" value={data.summary?.employees ?? data.employees.length}/><Stat label="Present today" value={data.summary?.presentToday ?? 0}/><Stat label="Pending requests" value={data.summary?.pendingRequests ?? data.requests.filter((r) => r.status === "PENDING").length}/></div>}
        {tab === "employees" && managedEmployee && <form className="card form-grid" onSubmit={(e) => { e.preventDefault(); void manageEmployeeAccount(managedEmployee.signInEnabled ? "password" : "enable"); }}>
          <h3 className="wide">Manage sign-in for {managedEmployee.name} ({managedEmployee.id})</h3>
          <PasswordFields password={managedPassword} confirmation={managedConfirmation} onPassword={setManagedPassword} onConfirmation={setManagedConfirmation} disabled={accountBusy || saving}/>
          <button className="primary" type="submit" disabled={accountBusy || saving}>{accountBusy ? "Updating…" : managedEmployee.signInEnabled ? "Save password" : "Enable sign-in with this password"}</button>
          {managedEmployee.signInEnabled && <button className="secondary-button" type="button" disabled={accountBusy || saving} onClick={() => void manageEmployeeAccount("disable")}>Disable sign-in</button>}
          <button className="secondary-button" type="button" disabled={accountBusy || saving} onClick={() => { setManagedEmployee(null); setManagedPassword(""); setManagedConfirmation(""); }}>Close</button>
        </form>}
        {tab === "employees" && <>{(role === "ADMIN" || data.permissions.hr_add_employee) && <form className="form-grid employee-form" onSubmit={(event) => void addEmployee(event)}><fieldset className="form-grid wide" disabled={saving}>
          <label>Employee ID<input required value={employee.id} onChange={(event) => setEmployee({ ...employee, id: event.target.value.toUpperCase() })}/></label>
          <label>Full name<input required value={employee.name} onChange={(event) => setEmployee({ ...employee, name: event.target.value })}/></label>
          <label>Work email<input required type="email" value={employee.email} onChange={(event) => setEmployee({ ...employee, email: event.target.value })}/></label>
          <label>Department<input required value={employee.department} onChange={(event) => setEmployee({ ...employee, department: event.target.value })}/></label>
          <label>Designation<input required value={employee.designation} onChange={(event) => setEmployee({ ...employee, designation: event.target.value })}/></label>
          <PasswordFields password={employeePassword} confirmation={employeePasswordConfirmation} onPassword={setEmployeePassword} onConfirmation={setEmployeePasswordConfirmation} disabled={employeeBusy || saving}/>
          <label className="wide">Employee face photo<input required type="file" accept="image/jpeg,image/png" onChange={(event) => setEmployeePhoto(event.target.files?.[0] ?? null)}/></label>
          {employeePhoto && <p className="photo-binding wide">This photo will be enrolled only under employee ID <strong>{employee.id || "(enter ID above)"}</strong>.</p>}
          <label className="consent-row wide"><input type="checkbox" checked={faceConsent} onChange={(event) => setFaceConsent(event.target.checked)}/><span>I have recorded the employee’s consent to face enrollment and attendance matching.</span></label>
          <button className="primary wide" type="submit" disabled={!employeePhoto || !faceConsent || employeeBusy || saving}>{employeeBusy ? "Saving employee…" : "Save employee and enroll face photo"}</button>
          {employeeFeedback && <p role="status" aria-live="polite" className="employee-feedback wide" style={{ margin: 0, padding: "11px 13px", border: "1px solid", borderRadius: 7, fontSize: 12, lineHeight: 1.5, overflowWrap: "anywhere", background: employeeFeedback.kind === "error" ? "#fff0ee" : employeeFeedback.kind === "success" ? "#e9f8ef" : "#edf2ff", borderColor: employeeFeedback.kind === "error" ? "#f4c6c0" : employeeFeedback.kind === "success" ? "#bce8cd" : "#ced8ff", color: employeeFeedback.kind === "error" ? "#a83c30" : employeeFeedback.kind === "success" ? "#1e7048" : "#2e4eb8" }}>{employeeFeedback.text}</p>}
        </fieldset></form>}{canShowRecords && <div className="table-wrap"><table><thead><tr><th>ID</th><th>Name</th><th>Work email / sign-in</th><th>Department</th><th>Designation</th><th>Face enrollment</th>{(role === "ADMIN" || data.permissions.hr_manage_employee_accounts) && <th>Sign-in</th>}</tr></thead><tbody>{data.employees.length === 0 ? <tr><td colSpan={role === "ADMIN" || data.permissions.hr_manage_employee_accounts ? 7 : 6} className="empty">No employees added yet.</td></tr> : data.employees.map((e) => <tr key={e.id}><td>{e.id}</td><td>{e.name}</td><td>{e.email ?? "—"}</td><td>{e.department}</td><td>{e.designation}</td><td>{e.faceEnrolled ? "Enrolled" : "Pending"}</td>{(role === "ADMIN" || data.permissions.hr_manage_employee_accounts) && <td>{e.signInEnabled ? "Enabled" : "Disabled"}<button className="secondary-button" disabled={saving} onClick={() => openEmployeeAccount(e)}>Manage sign-in</button></td>}</tr>)}</tbody></table></div>}</>}
        {role === "ADMIN" && tab === "hrUsers" && <><form className="form-grid employee-form" onSubmit={(event) => void addHrUser(event)}><fieldset className="form-grid wide" disabled={saving}>
          <label>HR ID<input required pattern="HR[0-9]{3}" title="Use an ID such as HR001" value={hrUser.id} onChange={(event) => setHrUser({ ...hrUser, id: event.target.value.toUpperCase() })}/></label>
          <label>Full name<input required maxLength={120} value={hrUser.name} onChange={(event) => setHrUser({ ...hrUser, name: event.target.value })}/></label>
          <label>Work email<input required type="email" maxLength={254} value={hrUser.email} onChange={(event) => setHrUser({ ...hrUser, email: event.target.value })}/></label>
          <label>Department<input required maxLength={80} value={hrUser.department} onChange={(event) => setHrUser({ ...hrUser, department: event.target.value })}/></label>
          <PasswordFields password={hrPassword} confirmation={hrPasswordConfirmation} onPassword={setHrPassword} onConfirmation={setHrPasswordConfirmation} disabled={hrCreateBusy || saving}/>
          <button className="primary wide" type="submit" disabled={hrCreateBusy || saving}>{hrCreateBusy ? "Creating account…" : "Create HR account"}</button>
        </fieldset></form>{canShowRecords && <div className="table-wrap"><table><thead><tr><th>HR ID</th><th>Name</th><th>Department</th><th>Role</th></tr></thead><tbody>{data.hrUsers.length === 0 ? <tr><td colSpan={4} className="empty">No HR accounts yet.</td></tr> : data.hrUsers.map((hr) => <tr key={hr.accountId}><td>{hr.id}</td><td>{hr.name}</td><td>{hr.department}</td><td>HR</td></tr>)}</tbody></table></div>}</>}
        {recordTabs.includes(tab) && <div>
          <button type="button" className="secondary-button" disabled={refreshing || saving} onClick={() => void refresh()}>Refresh records</button>
          {recordsStatus === "loading" && <p role="status">Loading records…</p>}
        </div>}
        {["attendance", "reports"].includes(tab) && <div className="record-filters">
          <label>Attendance month<input type="month" value={attendanceMonth} disabled={saving || exportBusy} onChange={(e) => {
            if (e.target.value) void changeAttendanceView({ month: e.target.value, page: 1 });
          }}/></label>
          <label>Attendance type<select value={attendanceFilter} disabled={saving || exportBusy} onChange={(e) => void changeAttendanceView({ mode: e.target.value, page: 1 })}>
            <option value="ALL">All attendance</option><option value="IN_OFFICE_GEOTAG">In office</option>
            <option value="OUT_OF_OFFICE">Out of office</option><option value="ON_DUTY_OUT_OF_GEOTAG">Approved on-duty</option>
          </select></label>
          <span>{data.attendanceMeta?.month === attendanceMonth && data.attendanceMeta?.mode === attendanceFilter ? `${data.attendanceMeta.total} records` : "Loading selected period…"}</span>
        </div>}
        {tab === "attendance" && canShowRecords && <Records records={data.attendance} canViewPhotos={role === "ADMIN" || data.permissions.hr_geotag_monitor}/>}
        {tab === "requests" && canShowRecords && <div className="request-list">{data.requests.length === 0 ? <p className="empty">No on-duty requests yet.</p> : data.requests.map((r) => <article className="request" key={r.id}><div><strong>{r.employeeName} <span className="muted">({r.employeeId})</span></strong><p>{r.locationName} · {r.reason}</p><small>{formatBusinessDateTime(r.createdAt)} · {r.status}</small></div>{r.status === "PENDING" && <div className="actions"><button className="approve" disabled={saving || !!refreshError} onClick={() => void mutate({ action: "decision", id: r.id, status: "APPROVED" })}>Approve</button><button className="reject" disabled={saving || !!refreshError} onClick={() => void mutate({ action: "decision", id: r.id, status: "REJECTED" })}>Reject</button></div>}</article>)}</div>}
        {tab === "reports" && canShowRecords && <Records records={data.attendance} canViewPhotos={role === "ADMIN" || data.permissions.hr_geotag_monitor}/>}
        {recordTabs.includes(tab) && canShowRecords && activeMeta && <div className="pagination">
          <button type="button" className="secondary-button" disabled={attendancePage <= 1 || refreshing || saving || exportBusy} onClick={() => void changeAttendanceView({ page: attendancePage - 1 })}>Previous</button>
          <span>{activeMeta.total} records · Page {attendancePage} of {Math.max(1, Math.ceil(activeMeta.total / activeMeta.pageSize))}</span>
          <button type="button" className="secondary-button" disabled={attendancePage * activeMeta.pageSize >= activeMeta.total || refreshing || saving || exportBusy} onClick={() => void changeAttendanceView({ page: attendancePage + 1 })}>Next</button>
        </div>}
      </section>}
    </section>
  </main>;
}

function Stat({ label, value }: { label: string; value: number }) { return <div className="stat"><span>{label}</span><strong>{value}</strong></div>; }
function Records({ records, canViewPhotos }: { records: DashboardData["attendance"]; canViewPhotos: boolean }) { return <div className="table-wrap"><table><thead><tr><th>Employee</th><th>Check-in time (IST)</th><th>Mode</th><th>Location</th></tr></thead><tbody>{records.length === 0 ? <tr><td colSpan={4} className="empty">No attendance records yet.</td></tr> : records.map((r) => <tr key={r.id}><td><strong>{r.employeeName}</strong><small>{r.employeeId}</small></td><td>{formatBusinessDateTime(r.occurredAt)}</td><td>{r.mode === "IN_OFFICE_GEOTAG" ? "In office" : r.mode === "OUT_OF_OFFICE" ? "Out of office" : "Approved on-duty"}</td><td>
  {r.locationLabel}
  <details>
    <summary>Check-in details</summary>
    {r.latitude !== undefined && r.longitude !== undefined && <p>
      <a href={`https://www.google.com/maps/search/?api=1&query=${r.latitude},${r.longitude}`} target="_blank" rel="noreferrer">
        View submitted location
      </a>
      {r.accuracyMeters !== undefined && ` · ±${Math.ceil(r.accuracyMeters)} m reported accuracy`}
    </p>}
    {canViewPhotos && <CheckInPhoto id={r.id} employeeName={r.employeeName} occurredAt={r.occurredAt}/>}
  </details>
</td></tr>)}</tbody></table></div>; }

