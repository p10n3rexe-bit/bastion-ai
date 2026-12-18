const controlUrl = 'http://127.0.0.1:39091/';
export const browserActions = ['start','open','status','pair','stop','end','remove'] as const;
type BrowserAction = typeof browserActions[number];
type Reply = {
  code?: string; url?: string; chromium?: boolean; display?: boolean; bridge?: boolean; viewer?: boolean; profile?: boolean;
  memory?: number | null; storage?: number | null; cpuPercent?: number | null; chromiumRssKiB?: number | null;
};

export function browserControl(owner: number, key = process.env.BASTION_BROWSER_CONTROL_KEY) {
  if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key) || !owner) return undefined;
  return async (action: BrowserAction, signal: AbortSignal) => {
    const response = await fetch(controlUrl+action,{
      method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(35000)]),
      headers:{authorization:'Bearer '+key,'x-bastion-owner':String(owner)},
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(response.status === 409 ? 'browser_not_started' : 'browser_control_failed');
    }
    return await response.json() as Reply;
  };
}
