export type Role = "ADMIN" | "HR" | "EMPLOYEE";

export type Permissions = {
  hr_add_employee: boolean;
  hr_manage_employee_accounts: boolean;
  hr_geotag_monitor: boolean;
  hr_od_approvals: boolean;
  hr_monthly_download: boolean;
};

export type OfficeGeotag = {
  name: string;
  lat: number;
  lng: number;
  allowedRadiusMeters: number;
  accuracyMeters?: number;
  capturedAt?: string;
};

export type AttendanceRecord = {
  id: string;
  employeeId: string;
  employeeName: string;
  occurredAt: string;
  attendanceDate?: string;
  mode: "IN_OFFICE_GEOTAG" | "OUT_OF_OFFICE" | "ON_DUTY_OUT_OF_GEOTAG";
  locationLabel: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
};

export type DutyRequest = {
  id: string;
  employeeId: string;
  employeeName: string;
  locationName: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  createdAt: string;
};

export type Employee = { id: string; name: string; department: string; designation: string; email?: string; faceEnrolled?: boolean; signInEnabled?: boolean };
export type HrUser = { id: string; accountId: string; name: string; department: string };

export type DashboardData = {
  release?: string;
  accountId?: string;
  asOf?: string;
  summary?: { today: string; employees: number; presentToday: number; pendingRequests: number };
  attendanceMeta?: { total: number; page: number; pageSize: number; month: string; mode: string };
  requestsMeta?: { total: number; page: number; pageSize: number };
  accountEventsMeta?: { total: number; page: number; pageSize: number };
  employeesMeta?: { total: number; page: number; pageSize: number };
  hrUsersMeta?: { total: number; page: number; pageSize: number };
  company?: { id: string; code: string; name: string };
  accountEvents?: { id: string; action: string; outcome: string; actor: string; target: string; occurredAt: string }[];
  permissions: Permissions;
  office: OfficeGeotag;
  attendance: AttendanceRecord[];
  requests: DutyRequest[];
  employees: Employee[];
  hrUsers: HrUser[];
};
