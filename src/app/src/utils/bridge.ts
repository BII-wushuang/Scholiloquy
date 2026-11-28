import { invoke } from '@tauri-apps/api/core';
import { type as osType } from '@tauri-apps/plugin-os';

function invokeBridge<T>(command: string, args?: { payload: unknown }): Promise<T> {
  if (osType() === 'android') {
    return invoke<T>('android_mobile_operation', {
      command: command.replace('plugin:native-bridge|', ''),
      payload: args?.payload,
    });
  }
  return invoke<T>(command, args);
}

interface CopyURIRequest {
  uri: string;
  dst: string;
}

interface CopyURIResponse {
  name?: string;
  success: boolean;
  error?: string;
}

interface SetSystemUIVisibilityRequest {
  visible: boolean;
  darkMode: boolean;
}

interface SetSystemUIVisibilityResponse {
  success: boolean;
  error?: string;
}

interface GetStatusBarHeightResponse {
  height: number;
  error?: string;
}

interface GetSystemFontsListResponse {
  fonts: Record<string, string>; // { fontName: fontFamily }
  error?: string;
}

interface InterceptKeysRequest {
  volumeKeys?: boolean;
  backKey?: boolean;
}

interface LockScreenRequest {
  orientation: 'portrait' | 'landscape' | 'auto';
}

interface GetSystemColorSchemeResponse {
  colorScheme: 'light' | 'dark';
  error?: string;
}

interface GetSafeAreaInsetsResponse {
  top: number;
  right: number;
  bottom: number;
  left: number;
  error?: string;
}

interface GetScreenBrightnessResponse {
  brightness: number; // 0.0 to 1.0
  error?: string;
}

interface SetScreenBrightnessRequest {
  brightness: number; // 0.0 to 1.0
}

interface SetScreenBrightnessResponse {
  success: boolean;
  error?: string;
}

interface GetExternalSDCardPathResponse {
  path: string | null;
  error?: string;
}

interface SelectDirectoryResponse {
  cancelled?: boolean;
  uri?: string;
  path?: string;
  error?: string;
}

interface GetStorefrontRegionCodeResponse {
  regionCode?: string;
  error?: string;
}

export async function copyURIToPath(request: CopyURIRequest): Promise<CopyURIResponse> {
  const result = await invokeBridge<CopyURIResponse>('plugin:native-bridge|copy_uri_to_path', {
    payload: request,
  });

  return result;
}

export async function setSystemUIVisibility(
  request: SetSystemUIVisibilityRequest,
): Promise<SetSystemUIVisibilityResponse> {
  const result = await invokeBridge<SetSystemUIVisibilityResponse>(
    'plugin:native-bridge|set_system_ui_visibility',
    {
      payload: request,
    },
  );
  return result;
}

export async function getStatusBarHeight(): Promise<GetStatusBarHeightResponse> {
  const result = await invokeBridge<GetStatusBarHeightResponse>(
    'plugin:native-bridge|get_status_bar_height',
  );
  return result;
}

let cachedSysFontsResult: GetSystemFontsListResponse | null = null;

export async function getSysFontsList(): Promise<GetSystemFontsListResponse> {
  if (cachedSysFontsResult) {
    return cachedSysFontsResult;
  }
  try {
    const result = await invokeBridge<GetSystemFontsListResponse>(
      'plugin:native-bridge|get_sys_fonts_list',
    );
    cachedSysFontsResult = result;
    return result;
  } catch {
    return { fonts: {} };
  }
}

export async function interceptKeys(request: InterceptKeysRequest): Promise<void> {
  try {
    await invokeBridge('plugin:native-bridge|intercept_keys', {
      payload: request,
    });
  } catch {
    // native-bridge plugin not available
  }
}

export async function lockScreenOrientation(request: LockScreenRequest): Promise<void> {
  await invokeBridge('plugin:native-bridge|lock_screen_orientation', {
    payload: request,
  });
}

export async function getSystemColorScheme(): Promise<GetSystemColorSchemeResponse> {
  const result = await invokeBridge<GetSystemColorSchemeResponse>(
    'plugin:native-bridge|get_system_color_scheme',
  );
  return result;
}

export async function getSafeAreaInsets(): Promise<GetSafeAreaInsetsResponse> {
  const result = await invokeBridge<GetSafeAreaInsetsResponse>(
    'plugin:native-bridge|get_safe_area_insets',
  );
  return result;
}

export async function getScreenBrightness(): Promise<GetScreenBrightnessResponse> {
  const result = await invokeBridge<GetScreenBrightnessResponse>(
    'plugin:native-bridge|get_screen_brightness',
  );
  return result;
}

export async function setScreenBrightness(
  request: SetScreenBrightnessRequest,
): Promise<SetScreenBrightnessResponse> {
  const result = await invokeBridge<SetScreenBrightnessResponse>(
    'plugin:native-bridge|set_screen_brightness',
    {
      payload: request,
    },
  );
  return result;
}

export async function getExternalSDCardPath(): Promise<GetExternalSDCardPathResponse> {
  const result = await invokeBridge<GetExternalSDCardPathResponse>(
    'plugin:native-bridge|get_external_sdcard_path',
  );
  return result;
}

export async function selectDirectory(): Promise<SelectDirectoryResponse> {
  const result = await invokeBridge<SelectDirectoryResponse>('plugin:native-bridge|select_directory');
  return result;
}

export async function getStorefrontRegionCode(): Promise<GetStorefrontRegionCodeResponse> {
  const result = await invokeBridge<GetStorefrontRegionCodeResponse>(
    'plugin:native-bridge|get_storefront_region_code',
  );
  return result;
}
