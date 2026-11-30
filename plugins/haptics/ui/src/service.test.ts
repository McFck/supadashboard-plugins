import { pluginProcess, toast, type PluginProcessEvent } from '@supadashboard/kit';
import { afterEach, expect, it, vi } from 'vitest';
import { HapticsService } from './service';
import { DEFAULTS, toConfig } from './settings';

vi.mock('@supadashboard/kit', () => ({
  isRecord: (value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value),
  emitPluginEvent: vi.fn().mockResolvedValue(undefined),
  pluginProcess: {
    run: vi.fn(),
    spawn: vi.fn(),
    onPowerOff: vi.fn(),
    write: vi.fn(),
    kill: vi.fn().mockResolvedValue(undefined),
  },
  toast: { error: vi.fn() },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('keeps PC lock available when the vibration shell cannot start', async () => {
  vi.mocked(pluginProcess.run).mockResolvedValue({
    code: 0,
    stdout: 'List of devices attached\nTABLET\tdevice\n',
  });
  vi.mocked(pluginProcess.spawn).mockRejectedValue(new Error('Shell unavailable'));
  vi.mocked(pluginProcess.onPowerOff).mockResolvedValue(undefined);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const service = new HapticsService();
  const config = toConfig({ ...DEFAULTS, enabled: true, lockWithPc: true, adbPath: 'adb.exe' });
  try {
    await expect(service.configure(config)).resolves.toBe(true);
    expect(pluginProcess.onPowerOff).toHaveBeenLastCalledWith('haptics', 'adb.exe', [
      '-s',
      'TABLET',
      'shell',
      'input',
      'keyevent',
      '223',
    ]);
    await service.configure({ ...config, enabled: false });
    expect(pluginProcess.onPowerOff).toHaveBeenLastCalledWith('haptics', 'adb.exe', null);
  } finally {
    service.destroy();
    warning.mockRestore();
  }
});

it('auto-opens Artemis when ADB takes six seconds to start after boot', async () => {
  vi.useFakeTimers();
  const run = vi.mocked(pluginProcess.run);
  run.mockImplementation(async (_plugin, _adb, args, timeout) => {
    if (args[0] === 'devices') {
      const startup = 6000;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(timeout, startup)));
      if (timeout < startup) {
        throw new Error('The program timed out');
      }
      return { code: 0, stdout: 'List of devices attached\nTABLET\tdevice\n' };
    }
    return { code: 0, stdout: 'package:com.limelight.noir\nStatus: ok\n' };
  });
  vi.mocked(pluginProcess.spawn).mockResolvedValue(1);
  const service = new HapticsService();
  try {
    const connected = service.configure(
      toConfig({
        ...DEFAULTS,
        enabled: true,
        artemis: true,
        artemisHost: 'PC',
        adbPath: 'adb.exe',
      }),
    );
    await vi.advanceTimersByTimeAsync(6000);
    await expect(connected).resolves.toBe(true);
    expect(run.mock.calls.filter(([, , args]) => args.includes('am'))).toHaveLength(1);
  } finally {
    service.destroy();
  }
});

it('stops failed ADB discovery after three attempts and retries when Windows resumes', async () => {
  vi.useFakeTimers();
  const run = vi.mocked(pluginProcess.run);
  run.mockRejectedValue(new Error('The program timed out'));
  vi.mocked(pluginProcess.spawn).mockResolvedValue(1);
  const service = new HapticsService();
  try {
    await expect(
      service.configure(toConfig({ ...DEFAULTS, enabled: true, adbPath: 'adb.exe' })),
    ).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(toast.error).toHaveBeenCalledTimes(1);

    await service.resume();
    expect(run).toHaveBeenCalledTimes(4);
    run.mockResolvedValue({ code: 0, stdout: 'List of devices attached\nTABLET\tdevice\n' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.tabletReady()).toBe(true);
  } finally {
    service.destroy();
  }
});

it('keeps looking for a tablet when ADB is healthy and the tablet is unplugged', async () => {
  vi.useFakeTimers();
  const run = vi.mocked(pluginProcess.run);
  run.mockResolvedValue({ code: 0, stdout: 'List of devices attached\n' });
  vi.mocked(pluginProcess.spawn).mockResolvedValue(1);
  const service = new HapticsService();
  try {
    await expect(
      service.configure(toConfig({ ...DEFAULTS, enabled: true, adbPath: 'adb.exe' })),
    ).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(toast.error).not.toHaveBeenCalled();

    run.mockResolvedValue({ code: 0, stdout: 'List of devices attached\nTABLET\tdevice\n' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(service.tabletReady()).toBe(true);
  } finally {
    service.destroy();
  }
});

it('launches on wake with ADB still connected and on a fast replug with the same serial', async () => {
  vi.useFakeTimers();
  const run = vi.mocked(pluginProcess.run);
  run.mockImplementation(async (_plugin, _adb, args) => {
    if (args[0] === 'devices') {
      return { code: 0, stdout: 'List of devices attached\nTABLET\tdevice\n' };
    }
    return { code: 0, stdout: 'package:com.limelight.noir\nStatus: ok\n' };
  });
  let shellEvent: ((event: PluginProcessEvent) => void) | undefined;
  vi.mocked(pluginProcess.spawn).mockImplementation(async (_plugin, _adb, _args, onEvent) => {
    shellEvent = onEvent;
    return 1;
  });
  const service = new HapticsService();
  const launches = () => run.mock.calls.filter(([, , args]) => args.includes('am')).length;
  const replug = () => shellEvent?.({ kind: 'exited', code: 1 });
  try {
    await service.configure(
      toConfig({
        ...DEFAULTS,
        enabled: true,
        artemis: true,
        artemisHost: 'PC',
        adbPath: 'adb.exe',
      }),
    );
    expect(launches()).toBe(1);
    await service.resume();
    expect(launches()).toBe(2);
    replug();
    await vi.advanceTimersByTimeAsync(5000);
    expect(launches()).toBe(2);
    replug();
    await vi.advanceTimersByTimeAsync(5000);
    expect(launches()).toBe(3);
  } finally {
    replug();
    service.destroy();
  }
});

it.each([
  { scenario: 'with the PC already awake', resume: false },
  { scenario: 'after the PC resumes', resume: true },
])('opens Virtual Display once after the tablet unlocks $scenario', async ({ resume }) => {
  vi.useFakeTimers();
  const run = vi.mocked(pluginProcess.run);
  let policy = '';
  const setScreen = (screen: 'OFF' | 'ON', showing: boolean) => {
    policy = `  KeyguardServiceDelegate\r\n   showing=${showing}\r\n   screenState=SCREEN_STATE_${screen}\r\n`;
  };
  run.mockImplementation(async (_plugin, _adb, args) => {
    if (args[0] === 'devices') {
      return { code: 0, stdout: 'List of devices attached\nTABLET\tdevice\n' };
    }
    if (args.includes('dumpsys')) {
      return { code: 0, stdout: policy };
    }
    return { code: 0, stdout: 'package:com.limelight.noir\nStatus: ok\n' };
  });
  vi.mocked(pluginProcess.spawn).mockResolvedValue(1);
  const launches = () => run.mock.calls.filter(([, , args]) => args.includes('am'));
  const service = new HapticsService();
  try {
    setScreen('ON', false);
    await service.configure(
      toConfig({
        ...DEFAULTS,
        enabled: true,
        artemis: true,
        artemisHost: 'PC',
        adbPath: 'adb.exe',
      }),
    );
    expect(launches()).toHaveLength(1);

    setScreen('OFF', false);
    if (resume) {
      await service.resume();
      expect(run.mock.calls.filter(([, , args]) => args.includes('224'))).toHaveLength(2);
      expect(launches()).toHaveLength(1);
    }
    await vi.advanceTimersByTimeAsync(5000);
    setScreen('ON', true);
    await vi.advanceTimersByTimeAsync(5000);
    policy = '';
    await vi.advanceTimersByTimeAsync(5000);
    expect(launches()).toHaveLength(1);

    setScreen('ON', false);
    await vi.advanceTimersByTimeAsync(15000);
    expect(launches()).toHaveLength(2);
    expect(launches()[1][2]).toContain("'Virtual Display'");
    expect(pluginProcess.spawn).toHaveBeenCalledTimes(1);
  } finally {
    service.destroy();
  }
});

it('rejects unknown strengths and pulse kinds before they reach the tablet shell', async () => {
  vi.mocked(pluginProcess.run).mockResolvedValue({
    code: 0,
    stdout: 'List of devices attached\nTABLET\tdevice\n',
  });
  vi.mocked(pluginProcess.spawn).mockResolvedValue(1);
  vi.mocked(pluginProcess.write).mockResolvedValue(undefined);
  const service = new HapticsService();
  const config = toConfig({ ...DEFAULTS, enabled: true, adbPath: 'adb.exe' });
  try {
    expect(() => service.configure({ ...config, strength: 'huge' })).toThrow('Invalid');
    await service.configure(config);
    service.pulse({ kind: 'nope' });
    service.pulse(null);
    expect(pluginProcess.write).not.toHaveBeenCalled();
  } finally {
    service.destroy();
  }
});
