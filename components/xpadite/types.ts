export interface TaskSession {
  id: string
  startTs: number
  endTs: number | null
  note: string
  tags: string[]
}

export interface Task {
  id: string
  text: string
  done: boolean
  journal: string
  timerStart: number | null
  timerEnd: number | null
  actId: string
  milestone?: boolean
  sessions: TaskSession[]
  noteDone?: boolean
  linkedSessionId?: string  // set when auto-created by Clock In; matches the WorkSession id
  aiPlanId?: string          // set when created by AI Coach
  attachments?: TaskAttachment[]
  parentTaskId?: string      // set for sub-tasks; references a top-level task's id
  taskColor?: string         // user-chosen highlight color key (e.g. 'yellow', 'blue')
  isPriority?: boolean       // user-marked as urgent/important
  plannerSectionId?: string  // block.id of the linked Planner section for this task on its date
  sourceEventId?: string     // v1.328: set while this task is the linked task of a My Schedule deadline event (task id is 'dl-<eventId>')
  completedAt?: number | null // v1.345: epoch ms of the REAL completion (set when the checkbox is ticked, cleared when unticked). Never back-filled for older tasks.
  due?: { date: string; time?: string | null; dateOnly: boolean } // v1.345: this task's own due date (tasks that are not My Schedule deadlines). `time` is wall-clock HH:MM in the selected timezone.
}

export interface DeadlineInfo {
  targetDate: string        // YYYY-MM-DD the user chose for the deadline
  completedAt: number | null // epoch ms when the user marked it complete
}

/** v1.361: the user's answer to "Did you meet the deadline…?" for ONE deadline (see deadlineAck.ts). `dueAt` ties it to the exact deadline it was given for. */
export interface DeadlineAck { dueAt: number; outcome: 'met' | 'missed'; at: number }

export interface DayData {
  productive: boolean
  hyper: boolean
  notes: string
  tasks: Task[]
  journal: string
  milestone?: boolean
  goal?: boolean
  deadline?: DeadlineInfo
  attachments?: TaskAttachment[]
  /** v1.361: answers to the deadline question, by deadline item id (event id or task id), for deadlines whose marker sits on this day */
  deadlineAcks?: Record<string, DeadlineAck>
}

export type CalendarData = Record<string, DayData>

export interface WorkSession {
  id: string
  actId: string
  actName: string
  actColor: string
  startTs: number
  endTs: number | null
  dateKey: string
}

export interface Activity {
  id: string
  name: string
  color: string
  emoji?: string
  countsTowardProductivity?: boolean  // undefined/true = productive; false = non-productive (Meal, Break)
}

export interface ActiveSession {
  id: string
  actId: string
  actName: string
  actColor: string
  startTs: number
  dateKey: string
}

export interface ActiveTaskTimer {
  taskId: string
  dateKey: string
  sessionId: string
  startTs: number
  taskText: string
  taskIndex: number
}

export type RepeatFrequency = 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly'

// ── AI Coach types ─────────────────────────────────────────────────────────────

// ─── Journal block system ─────────────────────────────────────────────────────

// A section's single content area, OR one half of a split section. Mirrors
// the same "text or image" duality every top-level JournalBlock already has,
// just scoped down to live inside a section instead of the block grid.
export interface SectionCell {
  kind: 'content' | 'image'
  content?: string      // Tiptap JSON, kind==='content'
  src?: string          // data URL, kind==='image'
  thumbnail?: string
  name?: string
  canvasData?: string   // present if this image came from an MMC drawing — keeps "Edit Mind Map" available
  width?: number        // intelligent-sized display width, percent of the cell's own box; user-resizable after insert
}

export interface JournalBlock {
  id: string
  type: 'text' | 'section' | 'image' | 'drawing'
  content?: string      // Tiptap JSON for text/section blocks
  src?: string          // data URL for image/drawing blocks
  thumbnail?: string    // small preview for image/drawing blocks
  sectionColor?: string // 'plain' | 'blue' | 'green' | 'peach' | 'pink' | 'lavender' | 'yellow' | 'teal' | 'rosewood'
  name?: string         // display label for image/drawing
  width?: number        // layout width percent (15–100), default 100
  height?: number       // explicit height in px; undefined = auto (natural image height)
  collapsed?: boolean   // section body hidden (presentational only); undefined/false = expanded
  important?: boolean   // v1.348: section marked important (a small star beside the title); undefined/false = not marked
  quickPinAt?: number   // v1.364: epoch ms this section was pinned to the Planner's Pinned list (absent = not pinned); the list order is this number
  // v1.349: `createdAt` is the section's immutable creation time (set once, never rewritten by edits/saves/syncs). `displayAt` is an OPTIONAL user-chosen
  // value for the bottom-right stamp; when absent the stamp shows createdAt. Clearing displayAt ("Use original") restores the creation time.
  displayAt?: number
  labelId?: string    // v1.351: a Library label (by id) assigned to THIS Planner section; the section stays a Planner section (nothing is created in the Library)
  sourceTaskId?: string // TM source task id — for duplicate-detection only, no sync
  // Mind Mapping Canvas ('drawing' blocks only): the live, editable object list
  // (JSON array of the canvas's own object shape) — `src`/`thumbnail` stay the
  // flattened PNG preview shown everywhere else. Absent on drawings saved
  // before this field existed; the canvas falls back to its old flat-image
  // behavior for those rather than breaking on missing data.
  canvasData?: string
  // Gallery ownership of a Mind Map. galleryItemId = the id of the Gallery item this block OWNS; every save of the block updates exactly that
  // item (never matched by time or picture). It survives moves/refreshes because it lives in the block itself.
  galleryItemId?: string
  // Set on a Mind Map created by Duplicate or Copy to Date (and on a new Mind Map whose first Gallery write failed): it has NO Gallery item
  // yet. It shares its picture with the original, so it must never be "matched" to the original's item — its first Mind Mapping Canvas save
  // creates its OWN item and records galleryItemId (the flag is then cleared).
  galleryExempt?: boolean
  // Section only, both optional and mutually set by "insert image"/"Split
  // Section"/"Merge Section": an unsplit section normally uses `content`
  // above exactly as before. `sectionImage` replaces that with a single
  // image (set only by pasting/dropping into a completely EMPTY section —
  // never forces a split). `partitions` splits the section into two
  // side-by-side cells (manual "Split Section", or auto-split when an image
  // lands in a section that already has content) with `partitionSplit`
  // (0–100, left cell's width %, default 50) controlling the divider.
  // Absent on every section created before this feature — renders identically
  // to today with no migration needed.
  sectionImage?: SectionCell
  partitions?: [SectionCell, SectionCell]
  partitionSplit?: number
  createdAt: number
  updatedAt: number
}

export interface JournalTimerSession {
  startTs: number  // Unix ms
  endTs: number    // Unix ms
}

export interface JournalDoc {
  v: 1
  title?: string
  blocks: JournalBlock[]
  timerSessions?: JournalTimerSession[]
  labelIds?: string[]      // assigned category/label ids (built-in + custom); a doc may have several
  folderId?: string | null // the one folder this doc is organized into; null/undefined = unfiled
  pinned?: boolean         // v1.349: pinned to the top of its Library view (metadata like labelIds/folderId; absent = not pinned)
  quickPinAt?: number      // v1.364: epoch ms this whole entry / Note was pinned to the Planner's Pinned list (absent = not pinned) — NOT the same as `pinned`
}

// ─── Library organization: Categories/Labels vs Folders ───────────────────────
// A LABEL describes what a document is about (a doc may have several).
// A FOLDER describes where a document is organized (a doc belongs to at most one).
// Built-in labels (Important/Priority/Reflections/Planning/Goals) are fixed
// constants in the app, not rows here — only user-created ones need identity.

export interface JournalLabel {
  id: string
  name: string
  color: string // hex string (e.g. '#7c3aed') — a preset, a saved custom color, or a one-off custom pick
}

export interface JournalFolder {
  id: string
  name: string
  color?: string // hex string — either one of the curated presets or a custom picker value
  createdAt?: number // epoch ms — when the folder was created (server created_at; shown on the Folders card)
}

export interface TaskAttachment {
  id: string
  name: string
  mimeType: string
  size: number
  url: string           // base64 data URI — persists across page refreshes
  thumbnail: string | null  // base64 JPEG for image previews
  addedAt: number       // Unix ms
  source: 'upload' | 'camera' | 'drawing'
}

export interface AIMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

export interface DraftTask {
  clientId: string
  title: string
  date: string          // YYYY-MM-DD
  startTime: string | null   // HH:mm
  endTime: string | null     // HH:mm
  estimatedMinutes: number
  activityId: string | null  // existing activity id (null = new)
  activityName: string
  reminderRecommended: boolean
  reminderEnabled: boolean   // user toggle
  priority: 'low' | 'medium' | 'high'
  notes: string | null
  attachments?: TaskAttachment[]
  aiPlanId: string
  done: boolean
}

export interface AIDraftPlan {
  id: string
  createdAt: number
  goal: {
    title: string
    description: string
    targetDate: string | null
    timelineType: 'fixed' | 'flexible'
    seriousness: string
    successDefinition: string
  }
  activitySuggestion: {
    suggestedName: string
    existingActivityId: string | null
    suggestedColor: string | null
    emoji: string | null
  }
  phases: Array<{ id: string; title: string; startDate: string; endDate: string; description?: string }>
  milestones: Array<{ id: string; title: string; date: string; description?: string }>
  tasks: DraftTask[]
  dateRange: { start: string; end: string }
  warnings: string[]
  assumptions: string[]
}

export type AIPlanState =
  | 'idle'
  | 'conversation'
  | 'ready_to_generate'
  | 'generating'
  | 'draft_ready'
  | 'editing'
  | 'validating'
  | 'saving'
  | 'saved'
  | 'failed'

// ─────────────────────────────────────────────────────────────────────────────

export interface Reminder {
  id: string
  taskId: string
  dateKey: string
  taskText: string
  reminderTime: string               // "HH:MM" 24-hour local time
  repeatFrequency: RepeatFrequency
  soundEnabled: boolean
  browserNotificationEnabled: boolean
  emailEnabled: boolean
  emailAddress: string
  isActive: boolean                  // true = user wants this reminder; never set false by local firing
  nextRunAt: number                  // Unix ms
  lastSentAt: number | null
  localFiredAt: number | null        // local-only, never synced to Supabase; set when in-app/sound/browser alert fires
  timezone?: string                  // IANA timezone captured at save time, e.g. "America/Vancouver"
  notificationsEnabled: boolean      // false = user muted future delivery; reminder itself stays intact
}
