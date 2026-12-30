// Stands in for the Firebase web SDK, an optional dependency of @capacitor-firebase/analytics.
// Only the app calls that plugin; the website uses gtag (see ui/analytics.ts).
export const getAnalytics = () => ({});
export const logEvent = () => {};
export const setAnalyticsCollectionEnabled = () => {};
export const setConsent = () => {};
export const setUserId = () => {};
export const setUserProperties = () => {};
