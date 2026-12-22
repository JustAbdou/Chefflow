import { deleteDoc } from "firebase/firestore";
import { getRestaurantDoc } from "./firestoreHelpers";

export function isActiveTemperatureLog(log) {
  return !!log && log.deleted !== true;
}

export async function deleteTemperatureLog(restaurantId, collectionName, logId) {
  if (!restaurantId || !collectionName || !logId) {
    throw new Error("Missing log details for deletion");
  }

  await deleteDoc(getRestaurantDoc(restaurantId, collectionName, logId));
}
