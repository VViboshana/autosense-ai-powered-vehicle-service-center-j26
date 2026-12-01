/** Shapes returned by /api/dashboard/* and /api/jobs (see backend/src/modules/dashboard and jobs). */
export type DashboardSummary = {
  vehiclesToday: number;
  vehiclesSameTimeLastWeek: number;
  bays: { total: number; occupied: number; free: number; uncertain: number };
  awaitingReview: { count: number; oldestAt: string | null };
  timeInBay: { averageMinutes: number | null; jobsDone: number };
  safety: { connected: boolean; openAlerts: number };
};

export type BayCard = {
  bayId: number;
  code: string;
  name: string;
  /** The camera that watches this bay (null when none is set) */
  camera: { cameraId: number; code: string; name: string } | null;
  /** The number plate the camera read on the parked vehicle (stable = the readings agree) */
  plate: { text: string; stable: boolean } | null;
  state: 'free' | 'occupied' | 'uncertain' | 'unknown';
  since: string | null;
  overlap: number | null;
  job: {
    jobId: number;
    jobNo: string;
    /** in_bay, inspecting or inspected (the stages in which the vehicle is in its bay) */
    stage: 'in_bay' | 'inspecting' | 'inspected';
    /** The job's latest damage inspection (component 2), or null when none was started */
    inspectionStatus: 'draft' | 'processing' | 'awaiting_review' | 'confirmed' | 'failed' | null;
    registrationNo: string;
    vehicle: string;
    service: string;
    bayEnteredAt: string | null;
    estimatedMinutes: number | null;
  } | null;
};

export type BayBoardData = {
  camera: { code: string; name: string; status: 'online' | 'offline' } | null;
  bays: BayCard[];
  nextInQueue: { jobNo: string; registrationNo: string; vehicle: string; waitingSince: string } | null;
};

export type ActionItem = {
  key: 'safety_alerts' | 'inspection_review' | 'maintenance_suggestions' | 'waiting_for_bay' | 'vehicle_requests' | 'cameras_offline';
  connected: boolean;
  count: number;
  detail: string | null;
  at: string | null;
};

export type JobStage = 'checked_in' | 'waiting_for_bay' | 'in_bay' | 'inspecting' | 'inspected' | 'ready' | 'completed' | 'cancelled';

export type JobListItem = {
  jobId: number;
  jobNo: string;
  registrationNo: string;
  vehicle: string;
  customer: string | null;
  service: string;
  stage: JobStage;
  bay: string | null;
  checkedInAt: string;
  estimatedMinutes: number | null;
  estimateLkr: number | null;
  advisor: string | null;
  vehicleId: number;
  /** This visit's maintenance forecast (component 3), once one is made */
  forecast: JobForecast | null;
  /** Live ETA from the time engine (eta-v1), for cars in a bay or in the queue (only on the Jobs list) */
  eta?: JobEta | null;
};

/** bayFreeAt: when its work starts (queued) or started; overrun: in its bay longer than its estimate */
export type JobEta = { method: string; bayFreeAt: string; readyAt: string; overrun: boolean; queued: boolean };

export type JobForecast = { forecastId: number; status: string; category: string; task: string | null; estimatedMinutes: number | null };
