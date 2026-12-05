/** Aus dem User-Agent eine kurze, verständliche Gerätebezeichnung ("Chrome auf Android"). */
export function deviceName(agent: string): string {
  const system = /iPad/.test(agent) ? "iPad" : /iPhone/.test(agent) ? "iPhone" : /Android/.test(agent) ? "Android"
    : /Windows/.test(agent) ? "Windows" : /Mac OS X/.test(agent) ? "Mac" : /Linux/.test(agent) ? "Linux" : "";
  const browser = /Edg(A|iOS)?\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /SamsungBrowser/.test(agent) ? "Samsung Internet"
    : /Firefox\/|FxiOS/.test(agent) ? "Firefox" : /Chrome\/|CriOS/.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "";
  if (browser && system) return `${browser} auf ${system}`;
  return browser || system || "Unbekanntes Gerät";
}
