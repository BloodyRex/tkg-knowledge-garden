/**
 * 首次使用引导的持久化状态。
 *
 * 只读写 kg_onboarding_version 一个键，不碰主题、收藏、知识库位置等其它配置。
 * 版本号与内容版本绑定：以后引导流程有大改时递增 ONBOARDING_VERSION，
 * 老用户会重新看到一次新版引导。
 */

export const ONBOARDING_KEY = 'kg_onboarding_version'
export const ONBOARDING_VERSION = 1

export type OnboardingResult = 'completed' | 'skipped'

export interface OnboardingRecord {
  version: number
  completed: boolean
  skipped: boolean
  updatedAt: string
}

function readCookie(): string | null {
  try {
    const prefix = `${ONBOARDING_KEY}=`
    const hit = document.cookie.split('; ').find((part) => part.startsWith(prefix))
    return hit ? decodeURIComponent(hit.slice(prefix.length)) : null
  } catch {
    return null
  }
}

function writeCookie(raw: string): void {
  try {
    // 桌面启动器每次可能换一个本地端口，localStorage 的 origin 会变；
    // cookie 不区分端口，作为同一台机器上的稳定兜底。
    document.cookie = `${ONBOARDING_KEY}=${encodeURIComponent(raw)}; Max-Age=31536000; Path=/; SameSite=Lax`
  } catch {
    /* ignore */
  }
}

export function readOnboarding(): OnboardingRecord | null {
  try {
    const raw = localStorage.getItem(ONBOARDING_KEY) ?? readCookie()
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<OnboardingRecord> | null
    if (!value || typeof value !== 'object') return null
    if (typeof value.version !== 'number') return null
    if (typeof value.completed !== 'boolean' || typeof value.skipped !== 'boolean') return null
    return {
      version: value.version,
      completed: value.completed,
      skipped: value.skipped,
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    }
  } catch {
    return null
  }
}

/** 只有“当前版本的引导已经完成或主动跳过”时，才不再自动弹出。 */
export function hasSeenOnboarding(): boolean {
  const record = readOnboarding()
  return (
    !!record &&
    record.version === ONBOARDING_VERSION &&
    (record.completed || record.skipped)
  )
}

/**
 * 保存引导结果。重复打开引导后再跳过，不会把此前的 completed 降级成 skipped。
 */
export function saveOnboarding(result: OnboardingResult): OnboardingRecord {
  const previous = readOnboarding()
  const sameVersion = previous?.version === ONBOARDING_VERSION
  const completed = (sameVersion && previous?.completed === true) || result === 'completed'
  const record: OnboardingRecord = {
    version: ONBOARDING_VERSION,
    completed,
    skipped: completed ? false : result === 'skipped' || (sameVersion && previous?.skipped === true),
    updatedAt: new Date().toISOString(),
  }
  const raw = JSON.stringify(record)
  try {
    localStorage.setItem(ONBOARDING_KEY, raw)
  } catch {
    /* 隐私模式或存储被禁用时，还有 cookie 兜底。 */
  }
  writeCookie(raw)
  return record
}
