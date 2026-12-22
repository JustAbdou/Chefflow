import { doc, getDoc, Timestamp, updateDoc } from "firebase/firestore";
import { auth, db } from "../../firebase";
import { getRestaurantDoc } from "./firestoreHelpers";

export function isActiveTemperatureLog(log) {
  return !!log && log.deleted !== true;
}

async function fetchCurrentUserAuditProfile() {
  const user = auth.currentUser;
  if (!user) {
    return { userId: null, email: null, name: null };
  }

  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    const data = snap.exists() ? snap.data() : {};
    return {
      userId: user.uid,
      email: user.email || data.email || null,
      name: data.fullName || data.name || user.displayName || null,
    };
  } catch (error) {
    console.warn("Could not load user profile for log deletion:", error?.message || error);
    return {
      userId: user.uid,
      email: user.email || null,
      name: user.displayName || null,
    };
  }
}

export async function softDeleteTemperatureLog(restaurantId, collectionName, logId) {
  if (!restaurantId || !collectionName || !logId) {
    throw new Error("Missing log details for deletion");
  }

  const deletedBy = await fetchCurrentUserAuditProfile();
  await updateDoc(getRestaurantDoc(restaurantId, collectionName, logId), {
    deleted: true,
    deletedAt: Timestamp.now(),
    deletedBy,
  });
}
