'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FiSettings } from 'react-icons/fi';
import { useChatStore } from '@/store/chatStore';
import { useApiKeyStore } from '@/store/apiKeyStore';
import { mergeCatalog, useModelCatalogStore } from '@/store/modelCatalogStore';
import { READING_PROVIDERS, discoverReadingModels, getReadingModels, isReadingProvider, validateModelId, defaultReadingModel } from '@/services/pi/models';
import { hasCli, hasMobileAccounts } from '@/services/environment';
import { signInChatGpt, signOutChatGpt, cancelChatGptSignIn, submitChatGptReturnLink, finishChatGptFromClipboard } from '@/services/pi/chatgptAccount';
import { nativeFetch } from '@/services/pi/tauriFetch';
import { safeProviderError } from '@/services/pi/chatEvents';

const ModelSelector: React.FC<{ disabled?: boolean }> = ({ disabled = false }) => {
  const { provider, modelId, setModel } = useChatStore();
  const { keys, setKey, removeKey, loadExternalTokens, errors, claudeCodeConnected } = useApiKeyStore();
  const { additions, addModels, replaceChatGptModels } = useModelCatalogStore();
  const [showSettings, setShowSettings] = useState(false);
  const connection = isReadingProvider(provider) ? provider : 'anthropic';
  const [apiKey, setApiKey] = useState('');
  const [customId, setCustomId] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [returnLink, setReturnLink] = useState('');
  const [codexModels, setCodexModels] = useState<{ id: string; name: string }[] | null>(null);
  const available = mergeCatalog(additions, codexModels);
  const desktopConnections = hasCli();
  const mobileAccounts = hasMobileAccounts();
  const connections = READING_PROVIDERS.filter((entry) =>
    entry.id === 'chatgpt' ? mobileAccounts : entry.id === 'openai-codex' ? desktopConnections : true);
  const selected = `${provider}:${modelId}`;

  const request = useRef(0);
  const refreshCodex = useCallback(async () => {
    const current = ++request.current;
    const models = await invoke<{ id: string; name: string }[]>('read_codex_catalog');
    if (current === request.current) setCodexModels(models);
    return models;
  }, []);

  useEffect(() => {
    if (!desktopConnections) return;
    const update = () => {
      if (!document.hidden) void refreshCodex().catch(() => { /* Keep the last usable catalogue. */ });
    };
    update();
    window.addEventListener('focus', update);
    const timer = window.setInterval(update, 60_000);
    return () => {
      window.removeEventListener('focus', update);
      window.clearInterval(timer);
    };
  }, [desktopConnections, refreshCodex]);

  const refresh = async () => {
    setBusy(true); setStatus('');
    try {
      if (connection === 'openai-codex') {
        const models = await refreshCodex();
        setStatus(`Loaded ${models.length} models from your local Codex catalogue.`);
        return;
      }
      await loadExternalTokens(connection);
      const key = useApiKeyStore.getState().getKey(connection);
      if (!key) throw new Error(useApiKeyStore.getState().errors[connection] || 'Connect an API key first.');
      const models = await discoverReadingModels(connection, key, nativeFetch);
      if (connection === 'chatgpt') {
        replaceChatGptModels(models);
        const selected = models.find((model) => model.id === modelId) ?? models[0];
        if (selected) setModel('chatgpt', selected.id);
      } else addModels(models.map((model) => ({ ...model, provider: connection })));
      setStatus(`Found ${models.length} chat models. Account access is checked when you send a message.`);
    } catch (error) { setStatus(safeProviderError(error)); }
    finally { setBusy(false); }
  };

  return (
    <div className='relative flex min-w-0 items-center gap-1'>
      <select aria-label='AI model' disabled={disabled} className='select select-ghost select-xs max-w-[210px] text-xs'
        value={selected} onChange={(event) => {
          const [nextProvider, ...id] = event.target.value.split(':');
          if (nextProvider) setModel(nextProvider, id.join(':'));
          setApiKey(''); setStatus(''); setCustomId('');
        }}>
        {!available.some((model) => `${model.provider}:${model.id}` === selected) && <option value={selected}>{modelId} (saved selection)</option>}
        {connections.map((entry) => (
          <optgroup key={entry.id} label={`${entry.label}${(keys[entry.id] || (entry.id === 'anthropic' && claudeCodeConnected)) ? '' : ' — connect first'}`}>
            {available.filter((model) => model.provider === entry.id).map((model) => (
              <option key={`${model.provider}:${model.id}`} value={`${model.provider}:${model.id}`}>{model.name}{model.provider === provider && model.id === modelId ? ` (${entry.label})` : ''}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <button type='button' className='btn btn-ghost btn-xs btn-square' aria-label='AI connection settings' title='AI connections and custom models'
        disabled={disabled} onClick={() => setShowSettings(!showSettings)}><FiSettings size={14} /></button>
      {showSettings && (
        <div className='absolute left-0 top-full z-50 mt-2 w-80 max-w-[85vw] space-y-3 rounded-lg border border-base-300 bg-base-100 p-4 shadow-xl' role='region' aria-label='AI connection settings'>
          <div className='flex items-center justify-between'><strong className='text-sm'>AI connections</strong><button type='button' className='btn btn-ghost btn-xs' onClick={() => { setShowSettings(false); setApiKey(''); }}>Close</button></div>
          <select aria-label='AI provider' className='select select-bordered select-sm w-full' value={connection}
            disabled={busy || disabled} onChange={(event) => {
              const next = event.target.value;
              if (!isReadingProvider(next)) return;
              const models = available.filter((model) => model.provider === next);
              const preferred = next === 'anthropic' ? defaultReadingModel().id : modelId;
              const model = models.find((model) => model.id === preferred) ?? models[0] ?? getReadingModels(next)[0];
              if (model) setModel(next, model.id);
              setApiKey(''); setCustomId(''); setStatus('');
            }}>
            {connections.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          <p className='text-xs opacity-70'>{keys[connection] ? 'Credentials loaded.' : connection === 'anthropic' && claudeCodeConnected ? 'Using your Claude Code sign-in.' : errors[connection] || 'No credentials loaded.'}</p>
          {connection === 'chatgpt' ? (
            <div className='space-y-2'>
              <p className='text-xs opacity-70'>Authorize Scholiloquy to use your eligible ChatGPT plan. Usage counts toward your plan limits. Your account is saved securely on this device.</p>
              <button type='button' className='btn btn-sm w-full' disabled={busy || disabled} onClick={async () => {
                setBusy(true); setReturnLink(''); setStatus('Complete sign-in in your default browser, then return to Scholiloquy.');
                try {
                  const account = await signInChatGpt();
                  await loadExternalTokens('chatgpt');
                  const key = useApiKeyStore.getState().getKey('chatgpt');
                  if (!key) throw new Error('ChatGPT sign-in did not finish. Try again.');
                  const models = await discoverReadingModels('chatgpt', key, nativeFetch);
                  replaceChatGptModels(models);
                  if (models[0]) setModel('chatgpt', models[0].id);
                  setStatus(account.email ? `Connected as ${account.email}.` : 'ChatGPT connected.');
                } catch (error) { setStatus(safeProviderError(error)); }
                finally { setBusy(false); setReturnLink(''); }
              }}>Continue with ChatGPT</button>
              {busy && <div className='space-y-2'>
                <p className='text-xs'>If the browser shows a 127.0.0.1 timeout, keep that page open. Copy its full address, return here, and tap Paste and finish sign-in. Do not start a new sign-in.</p>
                <button type='button' className='btn btn-sm w-full' onClick={async () => {
                  try {
                    await finishChatGptFromClipboard();
                    setReturnLink(''); setStatus('Verifying your ChatGPT account…');
                  } catch (error) { setStatus(safeProviderError(error)); }
                }}>Paste and finish sign-in</button>
                <input type='password' autoComplete='off' aria-label='ChatGPT return link' className='input input-bordered input-sm w-full'
                  value={returnLink} onChange={(event) => setReturnLink(event.target.value)} placeholder='Paste return link' />
                <button type='button' className='btn btn-xs' disabled={!returnLink.trim()} onClick={async () => {
                  try {
                    await submitChatGptReturnLink(returnLink);
                    setReturnLink(''); setStatus('Verifying your ChatGPT account…');
                  } catch (error) { setStatus(safeProviderError(error)); }
                }}>Finish sign-in</button>
                <button type='button' className='btn btn-ghost btn-xs' onClick={() => { void cancelChatGptSignIn(); }}>Cancel sign-in</button>
              </div>}
            </div>
          ) : connection !== 'openai-codex' ? (
            <form className='space-y-2' onSubmit={(event) => {
              event.preventDefault(); if (!apiKey.trim()) return;
              setKey(connection, apiKey); setApiKey(''); setStatus('API key connected for this session.');
            }}>
              <label className='text-xs'>API key<input aria-label='API key' type='password' autoComplete='off' className='input input-bordered input-sm mt-1 w-full' value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>
              <p className='text-xs opacity-60'>Kept in memory until you quit. API usage is billed by the provider.</p>
              <button type='submit' className='btn btn-sm' disabled={!apiKey.trim()}>Connect key</button>
            </form>
          ) : <p className='text-xs opacity-70'>Uses your existing Codex sign-in. Sign in with Codex on this computer, then reload credentials.</p>}
          <div className='flex flex-wrap gap-2'>
            {desktopConnections && <button type='button' className='btn btn-xs' disabled={busy || disabled} onClick={async () => {
              setBusy(true); setStatus('');
              try {
                await loadExternalTokens(connection);
                const state = useApiKeyStore.getState();
                if (state.getConfiguredProviders().includes(connection)) setStatus('Connection ready.');
                else setStatus(state.errors[connection] || 'Connect an API key to continue.');
              } finally { setBusy(false); }
            }}>Reload credentials</button>}
            <button type='button' className='btn btn-xs' disabled={busy || (connection !== 'openai-codex' && !keys[connection])} onClick={() => { void refresh(); }}>Refresh models</button>
            <button type='button' className='btn btn-ghost btn-xs' disabled={busy || !keys[connection]} onClick={async () => {
              try {
                if (connection === 'chatgpt') {
                  await signOutChatGpt();
                  replaceChatGptModels([]);
                }
                removeKey(connection); setStatus('Disconnected.');
              } catch (error) { setStatus(safeProviderError(error)); }
            }}>Disconnect</button>
          </div>
          <form className='space-y-2' onSubmit={(event) => {
            event.preventDefault();
            try {
              const id = validateModelId(customId);
              addModels([{ provider: connection, id, name: id }]); setModel(connection, id); setCustomId('');
              setStatus('Model selected. Your provider will check access on the next request.');
            } catch (error) { setStatus(safeProviderError(error)); }
          }}>
            <label className='text-xs'>Custom model ID<input aria-label='Custom model ID' className='input input-bordered input-sm mt-1 w-full' value={customId} onChange={(event) => setCustomId(event.target.value)} placeholder='Model ID from your provider' /></label>
            <button type='submit' className='btn btn-xs' disabled={!customId.trim()}>Use model</button>
          </form>
          {status && <p role='status' className='text-xs'>{status}</p>}
        </div>
      )}
    </div>
  );
};
export default ModelSelector;
