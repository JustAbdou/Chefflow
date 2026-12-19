/**
 * Writes the current period's roster and completion records.
 * Past periods are left alone. roster: true marks a period that has been saved.
 */
import { doc, getDoc, setDoc, writeBatch, serverTimestamp } from 'firebase/firestore'
import { auth, db } from '../../firebase'
import { getRestaurantDoc } from './firestoreHelpers'
import {
  cleaningPeriodLogId,
  periodKeyFor,
  storedPeriodKey,
  taskDisplayName,
  taskSortOrder,
} from './cleaningHelpers'

let cachedCleanerName = null

export async function getCleanerName() {
  if (cachedCleanerName) return cachedCleanerName
  const user = auth.currentUser
  if (!user) return 'Unknown'
  try {
    const snap = await getDoc(doc(db, 'users', user.uid))
    const data = snap.exists() ? snap.data() : {}
    cachedCleanerName = data.fullName || data.name || user.displayName || user.email?.split('@')[0] || 'Unknown'
  } catch (error) {
    console.warn('Cleaning: could not read profile name', error?.message || error)
    cachedCleanerName = user.displayName || user.email?.split('@')[0] || 'Unknown'
  }
  return cachedCleanerName
}

function logRef(restaurantId, frequency, date, taskId) {
  return getRestaurantDoc(restaurantId, 'cleaningTaskLogs', cleaningPeriodLogId(frequency, date, taskId))
}

function incompleteStubMatches(log, task, frequency, date) {
  const storedKey = storedPeriodKey(frequency, date)
  const dailyKey = periodKeyFor('daily', date)
  return log.roster === true
    && log.taskName === taskDisplayName(task)
    && log.sortOrder === taskSortOrder(task)
    && log.frequency === frequency
    && log.periodKey === storedKey
    && (frequency !== 'daily' || log.date === dailyKey)
}

export async function reconcileCleaningPeriod({ restaurantId, frequency, date, dueTasks, logs }) {
  if (!restaurantId) return
  const dueIds = new Set(dueTasks.map((task) => task.id))
  const byTaskId = new Map()
  logs.forEach((log) => {
    if (log.taskId) byTaskId.set(log.taskId, log)
  })

  const batch = writeBatch(db)
  let writes = 0

  dueTasks.forEach((task) => {
    const existing = byTaskId.get(task.id)
    const ref = logRef(restaurantId, frequency, date, task.id)
    if (!existing) {
      const stub = {
        taskId: task.id,
        taskName: taskDisplayName(task),
        frequency,
        periodKey: storedPeriodKey(frequency, date),
        sortOrder: taskSortOrder(task),
        roster: true,
      }
      if (frequency === 'daily') stub.date = periodKeyFor('daily', date)
      batch.set(ref, stub, { merge: true })
      writes += 1
      return
    }
    if (existing.completed === true) {
      if (existing.roster !== true) {
        batch.set(ref, { roster: true }, { merge: true })
        writes += 1
      }
      return
    }
    if (!incompleteStubMatches(existing, task, frequency, date)) {
      const patch = {
        taskName: taskDisplayName(task),
        frequency,
        periodKey: storedPeriodKey(frequency, date),
        sortOrder: taskSortOrder(task),
        roster: true,
      }
      if (frequency === 'daily') patch.date = periodKeyFor('daily', date)
      batch.set(ref, patch, { merge: true })
      writes += 1
    }
  })

  logs.forEach((log) => {
    if (!log.taskId || log.completed === true || dueIds.has(log.taskId)) return
    batch.delete(logRef(restaurantId, frequency, date, log.taskId))
    writes += 1
  })

  if (writes === 0) return
  await batch.commit()
}

export async function setCleaningCompleted({ restaurantId, task, frequency, date, completed, roster }) {
  if (!restaurantId || !task?.id || !auth.currentUser) return
  const payload = {
    taskId: task.id,
    taskName: taskDisplayName(task),
    frequency,
    periodKey: storedPeriodKey(frequency, date),
    completed: completed === true,
    completedAt: completed ? serverTimestamp() : null,
    completedBy: completed ? auth.currentUser.uid : null,
    completedByName: completed ? await getCleanerName() : null,
    sortOrder: taskSortOrder(task),
  }
  if (frequency === 'daily') payload.date = periodKeyFor('daily', date)
  if (roster) payload.roster = true
  await setDoc(logRef(restaurantId, frequency, date, task.id), payload, { merge: true })
}

export async function saveCleaningTaskOrder(restaurantId, orderedTasks) {
  if (!restaurantId) return
  const batch = writeBatch(db)
  let writes = 0
  orderedTasks.forEach((task, index) => {
    if (task.sortOrder === index) return
    batch.update(getRestaurantDoc(restaurantId, 'cleaningTasks', task.id), { sortOrder: index })
    writes += 1
  })
  if (writes === 0) return
  await batch.commit()
}
