/**
 * Cleaning checklists: daily (weekdays), weekly (Monday–Sunday), monthly.
 * Existing tasks have no frequency and are treated as daily.
 * A period is snapshotted by writing roster logs; those logs are the historical record.
 */

export const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

export const CLEANING_FREQUENCIES = ['daily', 'weekly', 'monthly']

export function taskFrequency(task) {
  return task?.frequency === 'weekly' || task?.frequency === 'monthly' ? task.frequency : 'daily'
}

export function taskDisplayName(task) {
  return task?.taskName || task?.name || ''
}

export function taskSortOrder(task) {
  const value = task?.sortOrder
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function compareCleaningTasks(a, b) {
  const ao = taskSortOrder(a)
  const bo = taskSortOrder(b)
  if (ao !== bo) {
    if (ao === null) return 1
    if (bo === null) return -1
    return ao - bo
  }
  return taskDisplayName(a).localeCompare(taskDisplayName(b))
}

export function getTodayWeekdayName() {
  return getWeekdayNameForDate(new Date())
}

export function getWeekdayNameForDate(d) {
  const date = d instanceof Date ? d : new Date(d)
  return date.toLocaleDateString('en-US', { weekday: 'long' })
}

export function getLocalDateKey(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function startOfLocalDay(d = new Date()) {
  const date = new Date(d)
  date.setHours(0, 0, 0, 0)
  return date
}

/** Monday 00:00 local for the week containing `date`. Sunday belongs to the previous Monday. */
export function mondayOfWeek(date = new Date()) {
  const d = startOfLocalDay(date)
  const day = d.getDay()
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  return d
}

export function monthKey(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  return `${y}-${m}`
}

/** Human period key: daily YYYY-MM-DD, weekly Monday YYYY-MM-DD, monthly YYYY-MM. */
export function periodKeyFor(frequency, date = new Date()) {
  if (frequency === 'weekly') return getLocalDateKey(mondayOfWeek(date))
  if (frequency === 'monthly') return monthKey(date)
  return getLocalDateKey(date)
}

/** Firestore query value. Weekly and monthly are prefixed so they never match a daily date. */
export function storedPeriodKey(frequency, date = new Date()) {
  const key = periodKeyFor(frequency, date)
  if (frequency === 'daily') return key
  return `${frequency}_${key}`
}

export function cleaningPeriodStamp(date = new Date()) {
  return `${periodKeyFor('daily', date)}|${periodKeyFor('weekly', date)}|${periodKeyFor('monthly', date)}`
}

export function isCurrentPeriod(frequency, date, now = new Date()) {
  return periodKeyFor(frequency, date) === periodKeyFor(frequency, now)
}

export function addPeriod(frequency, date, delta) {
  const d = startOfLocalDay(date)
  if (frequency === 'weekly') {
    d.setDate(d.getDate() + delta * 7)
    return d
  }
  if (frequency === 'monthly') {
    return new Date(d.getFullYear(), d.getMonth() + delta, 1)
  }
  d.setDate(d.getDate() + delta)
  return d
}

export function nextPeriodAllowed(frequency, date, now = new Date()) {
  return periodKeyFor(frequency, addPeriod(frequency, date, 1)) <= periodKeyFor(frequency, now)
}

/** Existing daily log id: one log per task per calendar day. */
export function cleaningLogDocId(taskId, dateKey) {
  return `${dateKey}_${taskId}`
}

export function cleaningPeriodLogId(frequency, date, taskId) {
  if (frequency === 'daily') return cleaningLogDocId(taskId, getLocalDateKey(date))
  return `${storedPeriodKey(frequency, date)}_${taskId}`
}

export function periodQuery(frequency, date) {
  if (frequency === 'daily') {
    return { field: 'date', value: periodKeyFor('daily', date) }
  }
  return { field: 'periodKey', value: storedPeriodKey(frequency, date) }
}

export function isTaskActive(task) {
  return task?.active !== false && task?.isArchived !== true
}

export function tasksDueForPeriod(tasks, frequency, date) {
  const weekday = getWeekdayNameForDate(date)
  return (tasks || [])
    .filter((task) => isTaskActive(task) && taskFrequency(task) === frequency)
    .filter((task) => {
      if (frequency !== 'daily') return true
      const days = Array.isArray(task.daysOfWeek) ? task.daysOfWeek : []
      return days.some((day) => String(day).trim() === weekday)
    })
    .sort(compareCleaningTasks)
}

export function filterTasksForWeekday(tasks, weekdayName) {
  const weekday = String(weekdayName || '').trim()
  return (tasks || [])
    .filter((task) => isTaskActive(task) && taskFrequency(task) === 'daily')
    .filter((task) => {
      const days = Array.isArray(task.daysOfWeek) ? task.daysOfWeek : []
      return days.some((day) => String(day).trim() === weekday)
    })
    .sort(compareCleaningTasks)
}

export function isTaskCompletedForDate(logsByTaskId, taskId) {
  const log = logsByTaskId[taskId]
  return !!(log && log.completed === true)
}

export function mapCleaningLog(docSnap) {
  const data = docSnap.data() || {}
  return {
    id: docSnap.id,
    taskId: data.taskId,
    taskName: data.taskName || '',
    frequency: data.frequency || 'daily',
    periodKey: data.periodKey || null,
    date: data.date || null,
    completed: data.completed === true,
    completedAt: data.completedAt || null,
    completedBy: data.completedBy || null,
    completedByName: data.completedByName || null,
    sortOrder: taskSortOrder(data),
    roster: data.roster === true,
  }
}

export function logInPeriod(log, frequency, date) {
  if (!log?.taskId) return false
  if (frequency === 'daily') return log.date === periodKeyFor('daily', date)
  return log.periodKey === storedPeriodKey(frequency, date)
}

function rowFromTask(task, log, current) {
  const completed = log?.completed === true
  return {
    id: task.id,
    taskName: completed && log?.taskName ? log.taskName : taskDisplayName(task),
    completed,
    completedAt: log?.completedAt || null,
    completedByName: log?.completedByName || null,
    sortOrder: taskSortOrder(task),
    overdue: !current && !completed,
    task: {
      id: task.id,
      taskName: taskDisplayName(task),
      sortOrder: taskSortOrder(task),
      frequency: taskFrequency(task),
    },
  }
}

function rowFromLog(log, current) {
  const completed = log.completed === true
  return {
    id: log.taskId,
    taskName: log.taskName || 'Cleaning task',
    completed,
    completedAt: log.completedAt || null,
    completedByName: log.completedByName || null,
    sortOrder: log.sortOrder,
    overdue: !current && !completed,
    task: {
      id: log.taskId,
      taskName: log.taskName || 'Cleaning task',
      sortOrder: log.sortOrder,
      frequency: log.frequency || 'daily',
    },
  }
}

/**
 * Current period: tasks due now, plus completed logs whose task is no longer due.
 * Past period with a roster: the saved logs only.
 * Past daily period with no roster: current weekday rules joined to existing logs.
 */
export function buildCleaningRows({ frequency, date, tasks, logs, now = new Date() }) {
  const periodLogs = (logs || []).filter((log) => logInPeriod(log, frequency, date))
  const current = isCurrentPeriod(frequency, date, now)
  const frozen = periodLogs.some((log) => log.roster === true)
  const due = tasksDueForPeriod(tasks, frequency, date)
  const byTaskId = {}
  periodLogs.forEach((log) => {
    if (log.taskId) byTaskId[log.taskId] = log
  })

  let rows
  if (current || (!frozen && frequency === 'daily')) {
    rows = due.map((task) => rowFromTask(task, byTaskId[task.id], current))
    if (current) {
      periodLogs.forEach((log) => {
        if (log.completed === true && !due.some((task) => task.id === log.taskId)) {
          rows.push(rowFromLog(log, true))
        }
      })
    }
  } else {
    rows = periodLogs.map((log) => rowFromLog(log, false))
  }

  rows.sort(compareCleaningTasks)
  const done = rows.filter((row) => row.completed).length
  const overdue = rows.filter((row) => row.overdue).length
  return {
    rows,
    done,
    total: rows.length,
    overdue,
    outstanding: rows.length - done,
    current,
    frozen,
  }
}

export function cleaningHomeSubtitle({ dailyDone, dailyTotal, weekLeft, monthLeft }) {
  if (!dailyTotal && !weekLeft && !monthLeft) return 'Daily, weekly and monthly tasks'
  const parts = []
  if (dailyTotal > 0) parts.push(`${dailyDone}/${dailyTotal} today`)
  if (weekLeft > 0) parts.push(`${weekLeft} this week`)
  if (monthLeft > 0) parts.push(`${monthLeft} this month`)
  return parts.join(' · ')
}

export function formatDailyLabel(date) {
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
}

export function formatWeekLabel(date) {
  const start = mondayOfWeek(date)
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  const sameMonth = start.getMonth() === end.getMonth()
  const startText = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const endText = end.toLocaleDateString('en-US', sameMonth ? { day: 'numeric' } : { month: 'short', day: 'numeric' })
  return `Week of ${startText} – ${endText}`
}

export function formatMonthLabel(date) {
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}

export function formatPeriodLabel(frequency, date) {
  if (frequency === 'weekly') return formatWeekLabel(date)
  if (frequency === 'monthly') return formatMonthLabel(date)
  return formatDailyLabel(date)
}

export function formatCompletedWhen(value) {
  if (!value) return ''
  let date = null
  if (typeof value?.toDate === 'function') date = value.toDate()
  else if (value instanceof Date) date = value
  else if (typeof value === 'string' || typeof value === 'number') date = new Date(value)
  if (!date || Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

export function completionCaption(row) {
  if (!row?.completed) return row?.overdue ? 'Overdue' : ''
  const when = formatCompletedWhen(row.completedAt)
  if (row.completedByName && when) return `${row.completedByName} · ${when}`
  return row.completedByName || when || 'Completed'
}

export function frequencyLabel(frequency) {
  if (frequency === 'weekly') return 'Weekly'
  if (frequency === 'monthly') return 'Monthly'
  return 'Daily'
}
