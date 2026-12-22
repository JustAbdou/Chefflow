import { getFunctions, httpsCallable } from 'firebase/functions';
import { app } from '../../firebase';

const functions = getFunctions(app, 'us-central1');

async function callFunction(name, data = {}) {
  const callable = httpsCallable(functions, name);
  const result = await callable(data);
  return result.data;
}

export const ensureAccountProfile = (data) => callFunction('ensureAccountProfile', data);
export const submitRestaurantApplication = (data) => callFunction('submitRestaurantApplication', data);
export const listMyApplications = () => callFunction('listMyApplications');
export const completeOnboardingStep = (data) => callFunction('completeOnboardingStep', data);
export const inviteStaff = (data) => callFunction('inviteStaff', data);
export const acceptInvitation = (data) => callFunction('acceptInvitation', data);
export const listRestaurantStaff = (data) => callFunction('listRestaurantStaff', data);
export const updateStaffMembership = (data) => callFunction('updateStaffMembership', data);
export const removeStaffMembership = (data) => callFunction('removeStaffMembership', data);
export const deleteStaffUser = (data) => callFunction('deleteStaffUser', data);
