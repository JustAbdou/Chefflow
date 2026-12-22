import { CommonActions, createNavigationContainerRef } from "@react-navigation/native";

export const navigationRef = createNavigationContainerRef();

export function navigateHome() {
  if (!navigationRef.isReady()) return;
  navigationRef.dispatch(
    CommonActions.navigate({
      name: "Main",
      params: { screen: "Dashboard" },
    })
  );
}

export function resetToRoute(name) {
  if (!navigationRef.isReady() || !name) return;
  navigationRef.dispatch(
    CommonActions.reset({
      index: 0,
      routes: [{ name }],
    })
  );
}
