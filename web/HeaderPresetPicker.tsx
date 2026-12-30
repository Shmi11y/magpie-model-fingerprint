import { useState } from 'react';
import {
  headerPresets as defaultHeaderPresets,
  presetHeaderText,
  type HeaderPreset,
} from '../src/header-presets';
import { AppMenu } from './AppMenu';
import type { Locale } from './locale';

export function HeaderPresetPicker({
  locale,
  presets = defaultHeaderPresets,
  presetId,
  headerText,
  error,
  onSelectPreset,
  onChangeText,
  onSyncLatest,
  compact = false,
}: {
  locale: Locale;
  presets?: readonly HeaderPreset[];
  presetId: string;
  headerText: string;
  error?: string;
  onSelectPreset: (id: string, nextText: string) => void;
  onChangeText: (text: string) => void;
  onSyncLatest?: () => Promise<HeaderPreset[] | null>;
  compact?: boolean;
}) {
  const tr = (hans: string, hant: string, en: string) =>
    locale === 'en' ? en : locale === 'zh-Hant' ? hant : hans;
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const [showRaw, setShowRaw] = useState(false);

  const selectedValue = presetId || (headerText.trim() ? '__custom__' : '');
  const options = [
    { value: '', label: tr('无（默认请求头）', '無（預設請求標頭）', 'None (default)') },
    ...presets.map((p) => ({
      value: p.id,
      label: `${p.name} · v${p.version}`,
      detail: p.headers['User-Agent'] || '',
    })),
    {
      value: '__custom__',
      label: tr('自定义请求头', '自訂請求標頭', 'Custom headers'),
    },
  ];

  const handleSync = async () => {
    if (!onSyncLatest || syncing) return;
    setSyncing(true);
    setSyncMsg('');
    try {
      const updated = await onSyncLatest();
      if (updated) {
        const codex = updated.find((p) => p.id === 'codex-cli');
        if (presetId) {
          const hit = updated.find((p) => p.id === presetId);
          if (hit) onSelectPreset(hit.id, presetHeaderText(hit));
        }
        setSyncMsg(
          codex
            ? tr(
                `已同步最新客户端版本（Codex ${codex.version}）`,
                `已同步最新用戶端版本（Codex ${codex.version}）`,
                `Synced latest versions (Codex ${codex.version})`,
              )
            : tr('已同步最新客户端版本', '已同步最新用戶端版本', 'Synced latest versions'),
        );
      } else {
        setSyncMsg(tr('同步失败，沿用内置版本', '同步失敗，沿用內建版本', 'Sync failed; using built-in versions'));
      }
    } catch {
      setSyncMsg(tr('同步失败，沿用内置版本', '同步失敗，沿用內建版本', 'Sync failed; using built-in versions'));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      className="header-preset-box"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        gridColumn: compact ? '1 / -1' : undefined,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          gap: 8,
        }}
      >
        <div className="catalog-field" style={{ flex: '1 1 220px', minWidth: 200 }}>
          <span>
            {tr(
              '客户端请求头伪装（解决中转 403）',
              '用戶端請求標頭偽裝（解決中轉 403）',
              'Client headers (fix relay 403)',
            )}
          </span>
          <AppMenu
            label={tr('客户端请求头', '用戶端請求標頭', 'Client headers')}
            value={selectedValue}
            options={options}
            onChange={(val) => {
              if (!val) {
                onSelectPreset('', '');
                setShowRaw(false);
                return;
              }
              if (val === '__custom__') {
                onSelectPreset('', headerText);
                setShowRaw(true);
                return;
              }
              const hit = presets.find((p) => p.id === val);
              onSelectPreset(val, hit ? presetHeaderText(hit) : '');
            }}
          />
        </div>
        {onSyncLatest && (
          <button
            type="button"
            className="secondary-button"
            disabled={syncing}
            onClick={() => void handleSync()}
            title={tr(
              '从 npm 获取最新 Codex CLI / Claude Code / OpenCode 版本号',
              '從 npm 取得最新 Codex CLI / Claude Code / OpenCode 版本號',
              'Fetch latest Codex CLI / Claude Code / OpenCode versions from npm',
            )}
          >
            {syncing
              ? tr('同步中…', '同步中…', 'Syncing…')
              : tr('同步最新版', '同步最新版', 'Sync latest')}
          </button>
        )}
        <button
          type="button"
          className="ghost-button"
          onClick={() => setShowRaw((v) => !v)}
        >
          {showRaw
            ? tr('收起编辑', '收合編輯', 'Hide')
            : tr('手动编辑', '手動編輯', 'Edit')}
        </button>
      </div>
      {(showRaw || selectedValue === '__custom__') && (
        <textarea
          rows={3}
          spellCheck={false}
          placeholder={'User-Agent: codex_cli_rs/0.180.0\noriginator: codex_cli_rs'}
          value={headerText}
          onChange={(e) => onChangeText(e.target.value)}
          style={{
            width: '100%',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 12,
            padding: '8px 10px',
            borderRadius: 8,
            boxSizing: 'border-box',
          }}
        />
      )}
      {error && <small className="bank-error">{error}</small>}
      {syncMsg && !error && <small className="muted-line">{syncMsg}</small>}
    </div>
  );
}
