/** Canonical icon and iOS/iPadOS splash specifications for Alabaster Notes. */

export interface IconAssetSpec {
  readonly file: string
  readonly width: number
  readonly height: number
  readonly source: 'icon.svg' | 'icon-dark.svg' | 'icon-maskable.svg'
  readonly opaque: boolean
}

export interface SplashDeviceSpec {
  readonly id: string
  readonly deviceWidth: number
  readonly deviceHeight: number
  readonly dpr: number
  readonly orientation: 'portrait' | 'landscape'
}

export interface SplashAssetSpec extends SplashDeviceSpec {
  readonly theme: 'light' | 'dark'
  readonly width: number
  readonly height: number
  readonly file: string
  readonly media: string
}

export const ICON_ASSET_SPECS: readonly IconAssetSpec[] = [
  {
    file: 'apple-touch-icon-180x180.png',
    width: 180,
    height: 180,
    source: 'icon.svg',
    opaque: true,
  },
  { file: 'pwa-64x64.png', width: 64, height: 64, source: 'icon-dark.svg', opaque: false },
  { file: 'pwa-192x192.png', width: 192, height: 192, source: 'icon-dark.svg', opaque: false },
  { file: 'pwa-512x512.png', width: 512, height: 512, source: 'icon-dark.svg', opaque: false },
  {
    file: 'maskable-icon-512x512.png',
    width: 512,
    height: 512,
    source: 'icon-maskable.svg',
    opaque: true,
  },
]

export const FAVICON_ICO_SIZES = [16, 32, 48] as const

const SPLASH_DEVICES: readonly SplashDeviceSpec[] = [
  // Modern iPhone portrait viewports
  { id: 'iphone-se', deviceWidth: 375, deviceHeight: 667, dpr: 2, orientation: 'portrait' },
  { id: 'iphone-14', deviceWidth: 390, deviceHeight: 844, dpr: 3, orientation: 'portrait' },
  { id: 'iphone-16', deviceWidth: 393, deviceHeight: 852, dpr: 3, orientation: 'portrait' },
  { id: 'iphone-16-pro', deviceWidth: 402, deviceHeight: 874, dpr: 3, orientation: 'portrait' },
  { id: 'iphone-14-plus', deviceWidth: 428, deviceHeight: 926, dpr: 3, orientation: 'portrait' },
  { id: 'iphone-16-plus', deviceWidth: 430, deviceHeight: 932, dpr: 3, orientation: 'portrait' },
  { id: 'iphone-16-pro-max', deviceWidth: 440, deviceHeight: 956, dpr: 3, orientation: 'portrait' },
  // Modern iPad portrait & landscape viewports
  { id: 'ipad-mini', deviceWidth: 744, deviceHeight: 1133, dpr: 2, orientation: 'portrait' },
  { id: 'ipad-mini', deviceWidth: 744, deviceHeight: 1133, dpr: 2, orientation: 'landscape' },
  { id: 'ipad-air-11', deviceWidth: 820, deviceHeight: 1180, dpr: 2, orientation: 'portrait' },
  { id: 'ipad-air-11', deviceWidth: 820, deviceHeight: 1180, dpr: 2, orientation: 'landscape' },
  { id: 'ipad-pro-11', deviceWidth: 834, deviceHeight: 1194, dpr: 2, orientation: 'portrait' },
  { id: 'ipad-pro-11', deviceWidth: 834, deviceHeight: 1194, dpr: 2, orientation: 'landscape' },
  { id: 'ipad-pro-11-m4', deviceWidth: 834, deviceHeight: 1210, dpr: 2, orientation: 'portrait' },
  { id: 'ipad-pro-11-m4', deviceWidth: 834, deviceHeight: 1210, dpr: 2, orientation: 'landscape' },
  { id: 'ipad-air-13', deviceWidth: 1024, deviceHeight: 1366, dpr: 2, orientation: 'portrait' },
  { id: 'ipad-air-13', deviceWidth: 1024, deviceHeight: 1366, dpr: 2, orientation: 'landscape' },
  { id: 'ipad-pro-13-m4', deviceWidth: 1032, deviceHeight: 1376, dpr: 2, orientation: 'portrait' },
  { id: 'ipad-pro-13-m4', deviceWidth: 1032, deviceHeight: 1376, dpr: 2, orientation: 'landscape' },
]

export const SPLASH_ASSET_SPECS: readonly SplashAssetSpec[] = SPLASH_DEVICES.flatMap((device) =>
  (['light', 'dark'] as const).map((theme) => {
    const width =
      device.orientation === 'portrait'
        ? device.deviceWidth * device.dpr
        : device.deviceHeight * device.dpr
    const height =
      device.orientation === 'portrait'
        ? device.deviceHeight * device.dpr
        : device.deviceWidth * device.dpr
    return {
      ...device,
      theme,
      width,
      height,
      file: `splash/${device.id}-${device.orientation}-${theme}.png`,
      media: `screen and (device-width: ${device.deviceWidth}px) and (device-height: ${device.deviceHeight}px) and (-webkit-device-pixel-ratio: ${device.dpr}) and (orientation: ${device.orientation}) and (prefers-color-scheme: ${theme})`,
    }
  }),
)
