'use client';

import React, { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { askClaudeCode } from '@/services/pi/claudeCode';
import { invoke } from '@tauri-apps/api/core';
import { hasMobileAccounts } from '@/services/environment';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { hasExportableNote, sessionMarkdown } from '@/services/pi/sessionExport';
import { eventDispatcher } from '@/utils/event';
import { claudeHandoffText } from '@/services/pi/chatgptAccount';
import { FiSend, FiX, FiPlus, FiCode, FiSearch, FiGlobe, FiDownload, FiTrash2, FiEdit2 } from 'react-icons/fi';
import { LuEraser } from 'react-icons/lu';
import { BsPin, BsPinFill } from 'react-icons/bs';
import clsx from 'clsx';
import { renderChatMarkdown } from '@/services/pi/chatMarkdown';
import 'katex/dist/katex.min.css';

import { useChatStore } from '@/store/chatStore';
import { useApiKeyStore } from '@/store/apiKeyStore';
import { useSidebarStore } from '@/store/sidebarStore';

import { createReadingAgent, buildSystemPrompt, buildUserMessageWithContext, chatMessagesToAgentMessages, webSearchTool } from '@/services/pi/agent';
import {
  editConversation,
  loadMessages,
  loadConversationIndex,
  type ChatMessage,
  type ConversationMeta,
} from '@/services/pi/chatPersistence';
import type { Agent } from '@earendil-works/pi-agent-core';
import { createChatEventHandler, safeProviderError } from '@/services/pi/chatEvents';
import ModelSelector from './ModelSelector';
import InspectOverlay from './InspectOverlay';

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
}

type DeleteTarget = number | 'chat';
type DeleteMenu = { target: DeleteTarget; x: number; y: number; selectedText: string };

const ChatPanel: React.FC = () => {
  const {
    isOpen, isPinned, panelWidth,
    pendingContext, currentChapter,
    bookTitle, bookAuthor, bookHash, currentChapterText,
    conversationId,
    provider, modelId, webSearchEnabled,
    setOpen, setPinned, setPanelWidth, setPendingContext,
    setConversationId, setWebSearchEnabled,
  } = useChatStore();

  const { appService } = useEnv();
  const bookData = useBookDataStore(state => state.booksData[bookHash]);
  const [exporting, setExporting] = useState(false);
  const isResizing = useRef(false);

  const handleResizeStart = (e: ReactPointerEvent) => {
    e.preventDefault();
    isResizing.current = true;
    const startX = e.clientX;
    const startWidth = panelWidth;

    const onMove = (ev: globalThis.PointerEvent) => {
      const delta = startX - ev.clientX;
      const newWidth = Math.max(280, Math.min(800, startWidth + delta));
      setPanelWidth(newWidth);
    };

    const onUp = () => {
      isResizing.current = false;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  };

  const { getKey, loadExternalTokens } = useApiKeyStore();
  const { sideBarBookKey } = useSidebarStore();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversations, setConversations] = useState<ConversationMeta[]>([]);
  const [input, setInput] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [sessionTitle, setSessionTitle] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteMenu, setDeleteMenu] = useState<DeleteMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [handoffStatus, setHandoffStatus] = useState('');
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [showInspect, setShowInspect] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);

  const agentRef = useRef<Agent | null>(null);
  const claudeRequest = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const sendLock = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const currentBookHash = useRef<string>('');

  // Load the connection used by this chat.
  useEffect(() => {
    void loadExternalTokens(provider);
  }, [loadExternalTokens, provider]);

  useEffect(() => () => {
    requestIdRef.current += 1;
    claudeRequest.current?.abort();
    agentRef.current?.abort();
  }, []);

  // Set book hash from sidebar book key
  useEffect(() => {
    if (sideBarBookKey) {
      const hash = sideBarBookKey.split('-')[0] || '';
      if (hash && hash !== currentBookHash.current) {
        requestIdRef.current += 1;
        claudeRequest.current?.abort();
        agentRef.current?.abort();
        agentRef.current = null;
        sendLock.current = false;
        currentBookHash.current = hash;
        setMessages([]);
        setStreamingContent('');
        setIsStreaming(false);
        setError(null);
        useChatStore.getState().setBookHash(hash);
        setConversations([]);
        setDeleteTarget(null);
        setHistoryBusy(true);
        const version = requestIdRef.current;
        const resume = async () => {
          const convos = await loadConversationIndex(hash);
          const latest = [...convos].sort((a, b) => b.lastMessageAt - a.lastMessageAt)[0];
          const loaded = latest ? await loadMessages(hash, latest.id) : [];
          if (version !== requestIdRef.current) return;
          setConversations(convos);
          setConversationId(latest?.id ?? generateId());
          setMessages(loaded);
        };
        void resume().catch(() => {
          if (version === requestIdRef.current) setError('Could not open the saved chats for this book.');
        }).finally(() => {
          if (version === requestIdRef.current) setHistoryBusy(false);
        });
      }
    }
  }, [sideBarBookKey, setConversationId]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  // Focus input when panel opens
  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  // Create/recreate agent when provider/model changes
  const getOrCreateAgent = useCallback(() => {
    if (!agentRef.current || agentRef.current.state.model.id !== modelId || agentRef.current.state.model.provider !== provider) {
      agentRef.current = createReadingAgent({
        provider,
        modelId,
        getApiKey: (p: string) => getKey(p),
      });
    }
    return agentRef.current;
  }, [provider, modelId, getKey]);

  const handleSend = async () => {
    const text = input.trim();
    if (!text && !pendingContext) return;
    if (isStreaming || historyBusy || deleteTarget !== null || !bookHash) return;

    if (sendLock.current) return;
    sendLock.current = true;
    setIsStreaming(true);
    setError(null);
    const requestId = ++requestIdRef.current;
    let agent: Agent | undefined;
    let useClaudeCode = false;
    const systemPrompt = buildSystemPrompt({ bookTitle, bookAuthor, chapterTitle: currentChapter, chapterText: currentChapterText, webSearchEnabled });
    try {
      await loadExternalTokens(provider);
      if (requestId !== requestIdRef.current) return;
      const auth = useApiKeyStore.getState();
      useClaudeCode = provider === 'anthropic' && !getKey(provider) && auth.claudeCodeConnected;
      if (!useClaudeCode) {
        if (!getKey(provider)) throw new Error(auth.errors[provider] || 'Open AI connection settings to connect this provider.');
        agent = getOrCreateAgent();
        agent.state.tools = webSearchEnabled && provider !== 'chatgpt' ? [webSearchTool] : [];
        agent.state.messages = [
          { role: 'system', content: systemPrompt, timestamp: Date.now() },
          ...chatMessagesToAgentMessages(messages, provider, modelId),
        ];
      }
    } catch (error) {
      if (requestId === requestIdRef.current) {
        setError(safeProviderError(error));
        setIsStreaming(false);
        sendLock.current = false;
      }
      return;
    }
    if (requestId !== requestIdRef.current) return;

    // Build full context message for the AI (includes surrounding text, chapter refs)
    const aiContent = buildUserMessageWithContext(
      text,
      pendingContext ? {
        selectedText: pendingContext.selectedText,
        surroundingText: pendingContext.surroundingText,
        chapterTitle: pendingContext.chapterTitle,
      } : null,
    );

    // Store user message with selection metadata for nice UI rendering
    const userMsg: ChatMessage = {
      role: 'user',
      content: text || 'What does this mean?',
      timestamp: Date.now(),
      ...(pendingContext ? {
        selection: {
          text: pendingContext.selectedText,
          chapter: pendingContext.chapterTitle,
        },
      } : {}),
    };
    const appendMessage = async (message: ChatMessage, newChat = false) => {
      const updated = await editConversation(bookHash, conversationId, { type: 'append', message, newChat });
      if (requestId === requestIdRef.current) {
        setConversations(updated.conversations);
        setMessages(updated.messages);
      }
    };
    try {
      await appendMessage(userMsg, messages.length === 0);
    } catch {
      if (requestId === requestIdRef.current) {
        setError('Could not save your message. Your draft is still here.');
        setIsStreaming(false);
        sendLock.current = false;
      }
      return;
    }
    if (requestId !== requestIdRef.current) return;
    setInput('');
    if (inputRef.current) inputRef.current.style.height = 'auto';
    setPendingContext(null);
    setIsStreaming(true);
    setStreamingContent('');
    setError(null);

    let replySaved = Promise.resolve();
    const addReply = (content: string) => {
      const reply: ChatMessage = { role: 'assistant', content, timestamp: Date.now() };
      replySaved = appendMessage(reply).catch(() => {
        if (requestId !== requestIdRef.current) return;
        setMessages((previous) => [...previous, reply]);
        setError('Could not save this reply to the chat history.');
      });
    };
    const onEvent = createChatEventHandler({
      onText: setStreamingContent,
      onMessage: addReply,
      onError: setError,
      onTool: setActiveTool,
      onFinish: () => {},
    });
    const unsubscribe = agent?.subscribe((event) => {
      if (requestId === requestIdRef.current) onEvent(event);
    });

    try {
      if (useClaudeCode) {
        const controller = new AbortController();
        claudeRequest.current = controller;
        const answer = await askClaudeCode({
          modelId, context: systemPrompt, history: messages, question: aiContent, webSearch: webSearchEnabled,
          signal: controller.signal,
          onText: (content) => { if (requestId === requestIdRef.current) setStreamingContent(content); },
        });
        if (requestId === requestIdRef.current && !controller.signal.aborted) {
          addReply(answer);
        }
      } else {
        await agent!.prompt(aiContent);
      }
    } catch (error) {
      if (requestId === requestIdRef.current && !claudeRequest.current?.signal.aborted) setError(safeProviderError(error));
    } finally {
      unsubscribe?.();
      await replySaved;
      if (requestId === requestIdRef.current) {
        claudeRequest.current = null;
        sendLock.current = false;
        setIsStreaming(false);
        setStreamingContent('');
        setActiveTool(null);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
    if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  const openConversation = (id: string, loaded: ChatMessage[]) => {
    setConversationId(id);
    setRenaming(false);
    setMessages(loaded);
    setStreamingContent('');
    setDeleteTarget(null);
    setError(null);
    agentRef.current = null;
  };

  const handleDelete = async () => {
    if (deleteTarget === null || historyBusy || sendLock.current) return;
    const version = requestIdRef.current;
    setHistoryBusy(true);
    try {
      const edit = deleteTarget === 'chat' ? { type: 'delete-chat' } as const
        : { type: 'delete-message', index: deleteTarget, expected: messages } as const;
      const updated = await editConversation(bookHash, conversationId, edit);
      if (version !== requestIdRef.current) return;
      setConversations(updated.conversations);
      openConversation(updated.messages.length ? conversationId : generateId(), updated.messages);
    } catch (error) {
      if (version === requestIdRef.current) {
        setDeleteTarget(null);
        setError(error instanceof Error ? error.message : 'Could not delete the selected item.');
      }
    } finally {
      if (version === requestIdRef.current) setHistoryBusy(false);
    }
  };

  const handleRename = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!sessionTitle.trim() || historyBusy || sendLock.current || isStreaming) return;
    const version = requestIdRef.current;
    setHistoryBusy(true);
    setError(null);
    try {
      const updated = await editConversation(bookHash, conversationId, { type: 'rename', name: sessionTitle });
      if (version !== requestIdRef.current) return;
      setConversations(updated.conversations);
      setRenaming(false);
    } catch (error) {
      if (version === requestIdRef.current) setError(error instanceof Error ? error.message : 'Could not rename this session.');
    } finally {
      if (version === requestIdRef.current) setHistoryBusy(false);
    }
  };

  useEffect(() => { setRenaming(false); }, [bookHash, conversationId]);
  useEffect(() => { if (renaming) { titleInputRef.current?.focus(); titleInputRef.current?.select(); } }, [renaming]);

  const handleAbort = () => {
    claudeRequest.current?.abort();
    agentRef.current?.abort();
  };

  const handleSwitchConversation = async (id: string) => {
    if (id === conversationId || historyBusy || sendLock.current) return;
    const version = requestIdRef.current;
    setHistoryBusy(true);
    try {
      const loaded = await loadMessages(bookHash, id);
      if (version === requestIdRef.current) openConversation(id, loaded);
    } catch {
      if (version === requestIdRef.current) setError('Could not open this chat.');
    } finally {
      if (version === requestIdRef.current) setHistoryBusy(false);
    }
  };

  useEffect(() => {
    setDeleteMenu(null);
  }, [bookHash, conversationId, isOpen, historyBusy, isStreaming]);

  useEffect(() => {
    if (!deleteMenu) return;
    const close = () => setDeleteMenu(null);
    const outside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('scroll', close, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [deleteMenu]);

  const openDeleteMenu = (event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, target: DeleteTarget) => {
    if ('key' in event && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    if (isStreaming || historyBusy || !messages.length) return;
    // Links retain the system menu. Text selections can still be copied from the chat menu.
    if ((event.target as Element).closest('a')) return;
    const selection = window.getSelection();
    const selectedText = selection && event.currentTarget.contains(selection.anchorNode)
      && event.currentTarget.contains(selection.focusNode) ? selection.toString() : '';
    event.preventDefault();
    event.stopPropagation();
    setDeleteTarget(null);
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = 'clientX' in event ? event.clientX : bounds.left;
    const y = 'clientY' in event ? event.clientY : bounds.bottom;
    setDeleteMenu({ target, x, y, selectedText });
  };

  const confirmDelete = (label: string) => (
    <div role='group' aria-label={label} className='flex flex-wrap items-center gap-2 text-xs'>
      <span>{label}</span>
      <button className='btn btn-ghost btn-sm min-h-11' disabled={historyBusy} onClick={() => setDeleteTarget(null)}>Cancel</button>
      <button className='btn btn-error btn-sm min-h-11' disabled={historyBusy} onClick={handleDelete}>Delete</button>
    </div>
  );

  const notes = bookData?.config?.booknotes ?? [];
  const canExport = !!appService && bookHash === sideBarBookKey?.split('-')[0]
    && !isStreaming && !historyBusy && !exporting && !renaming
    && (messages.length > 0 || notes.some(hasExportableNote));

  const exportSession = async () => {
    if (!canExport || !appService) return;
    const session = conversations.find(chat => chat.id === conversationId);
    const { filename, markdown } = sessionMarkdown(bookData?.book?.title || bookTitle, session?.name ?? '', notes, messages);
    setExporting(true);
    try {
      const saved = await appService.saveFile(filename, markdown, { mimeType: 'text/markdown' });
      eventDispatcher.dispatch('toast', { type: 'info', message: saved ? 'Markdown file saved' : 'No file saved', timeout: 2000 });
    } catch {
      setError('Could not save the Markdown file. Please try again.');
    } finally {
      setExporting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className={clsx(
        'chat-panel flex flex-col border-l border-base-300 bg-base-100',
        hasMobileAccounts() && 'ios-chat-panel',
        isPinned ? 'relative' : 'fixed right-0 top-0 bottom-0 z-[45] shadow-xl',
      )}
      style={{ '--chat-width': `${panelWidth}px` } as React.CSSProperties}
    >
      {/* Resize handle */}
      <div
        className='chat-resize absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/30 active:bg-primary/50 z-10'
        onPointerDown={handleResizeStart}
      />
      {/* Header */}
      <div className='flex items-center gap-1 border-b border-base-300 px-3 py-2'>
        <ModelSelector disabled={isStreaming} />
        <div className='flex-1' />
        <button
          className='btn btn-ghost btn-xs btn-square'
          onClick={() => setShowInspect(true)}
          title='Inspect LLM context'
        >
          <FiCode size={14} />
        </button>
        <button
          className='btn btn-ghost btn-xs btn-square'
          disabled={isStreaming || historyBusy}
          onClick={() => openConversation(generateId(), [])}
          title='New conversation'
        >
          <FiPlus size={14} />
        </button>
        <button
          className='chat-pin btn btn-ghost btn-xs btn-square'
          onClick={() => setPinned(!isPinned)}
          title={isPinned ? 'Unpin' : 'Pin'}
        >
          {isPinned ? <BsPinFill size={14} /> : <BsPin size={14} />}
        </button>
        <button
          className='btn btn-ghost btn-xs btn-square'
          onClick={() => setOpen(false)}
          title='Close'
        >
          <FiX size={14} />
        </button>
      </div>

      {/* Chapter context and session actions stay visible on touch devices. */}
      <div className='border-b border-base-300 px-3 py-1'>
        {currentChapter && <div className='truncate text-xs text-base-content/50'>{currentChapter}</div>}
        <div className='flex min-w-0 items-center gap-1'>
          {conversations.length > 0 ? (
            <select className='select select-ghost select-sm min-w-0 flex-1 text-xs'
              aria-label='Saved chats for this book'
              onContextMenu={(event) => openDeleteMenu(event, 'chat')}
              onKeyDown={(event) => openDeleteMenu(event, 'chat')}
              disabled={isStreaming || historyBusy || renaming} value={conversationId}
              onChange={(e) => handleSwitchConversation(e.target.value)}>
              {!conversations.some(chat => chat.id === conversationId) && <option value={conversationId}>New conversation</option>}
              {[...conversations].sort((a, b) => b.lastMessageAt - a.lastMessageAt).map(chat => (
                <option key={chat.id} value={chat.id}>{chat.name}</option>
              ))}
            </select>
          ) : <span className='min-w-0 flex-1 truncate text-xs'>New conversation</span>}
          <button type='button' className='btn btn-ghost btn-sm btn-square min-h-11 min-w-11'
            title='Export notes and chat as Markdown' aria-label='Export notes and chat as Markdown'
            disabled={!canExport} onClick={exportSession}>
            <FiDownload size={18} />
          </button>
          <button type='button' className='btn btn-ghost btn-sm btn-square min-h-11 min-w-11'
            title='Rename session' aria-label='Rename session'
            disabled={isStreaming || historyBusy || !conversations.some(chat => chat.id === conversationId)}
            onClick={() => { setSessionTitle(conversations.find(chat => chat.id === conversationId)?.name ?? ''); setRenaming(true); setDeleteTarget(null); }}>
            <FiEdit2 size={17} />
          </button>
          <button type='button' className='btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-error'
            title='Erase entire conversation' aria-label='Erase entire conversation'
            disabled={isStreaming || historyBusy || !messages.length}
            onClick={() => { setDeleteTarget('chat'); setRenaming(false); setDeleteMenu(null); }}>
            <FiTrash2 size={18} />
          </button>
        </div>
        {renaming && (
          <form onSubmit={handleRename} className='space-y-2 pb-2'>
            <label className='block text-xs'>Session title
              <input ref={titleInputRef} aria-label='Session title' maxLength={120} value={sessionTitle}
                className='input input-bordered input-sm mt-1 w-full' disabled={historyBusy}
                onChange={event => setSessionTitle(event.target.value)}
                onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRenaming(false); } }} />
            </label>
            <div className='flex justify-end gap-2'>
              <button type='button' className='btn btn-ghost btn-sm min-h-11' disabled={historyBusy} onClick={() => setRenaming(false)}>Cancel</button>
              <button type='submit' className='btn btn-primary btn-sm min-h-11' disabled={historyBusy || !sessionTitle.trim()}>Save title</button>
            </div>
          </form>
        )}
      </div>

      {deleteTarget === 'chat' && (
        <div className='border-b border-base-300 px-3 py-2'>
          {confirmDelete('Delete this entire chat?')}
        </div>
      )}

      {deleteMenu && (
        <div ref={menuRef} role='menu' aria-label='Chat actions'
          className='fixed z-50 w-40 rounded-md border border-base-300 bg-base-100 p-1 shadow-lg'
          style={{ left: `clamp(0px, ${deleteMenu.x}px, calc(100vw - 10rem))`,
            top: `clamp(0px, ${deleteMenu.y}px, calc(100vh - ${deleteMenu.selectedText ? '5rem' : '3rem'}))` }}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDeleteMenu(null); }}>
          {deleteMenu.selectedText && (
            <button type='button' role='menuitem' className='btn btn-ghost btn-sm w-full justify-start'
              onClick={() => {
                void navigator.clipboard.writeText(deleteMenu.selectedText).catch(() => setError('Could not copy the selected text.'));
                setDeleteMenu(null);
              }}>Copy</button>
          )}
          <button type='button' role='menuitem'
            className='btn btn-ghost btn-sm w-full justify-start text-error'
            onClick={() => { setDeleteTarget(deleteMenu.target); setDeleteMenu(null); }}>
            {deleteMenu.target === 'chat' ? 'Delete chat' : messages[deleteMenu.target]?.role === 'user' ? 'Delete message' : 'Delete reply'}
          </button>
        </div>
      )}

      {/* Messages */}
      <div className='flex-1 overflow-y-auto px-3 py-2 space-y-3 select-text'>
        {messages.length === 0 && !streamingContent && (
          <div className='flex items-center justify-center h-full text-base-content/30 text-sm'>
            Ask Scholi about the book or select a passage to discuss.
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={clsx('chat', msg.role === 'user' ? 'chat-end' : 'chat-start')}>
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Shift+F10 opens the same menu as right-click on this readable message. */}
            <div
              role='group'
              aria-label={msg.role === 'assistant' ? 'Reply' : 'Message'}
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
              tabIndex={0}
              onKeyDown={(event) => openDeleteMenu(event, i)}
              onContextMenu={(event) => openDeleteMenu(event, i)}
              className={clsx(
                'chat-bubble text-sm',
                msg.role === 'user' ? 'chat-bubble-primary' : 'chat-bubble bg-base-200 text-base-content',
              )}
            >
              {msg.role === 'user' ? (
                <div>
                  {msg.selection && (
                    <div className='border-l-2 border-white/40 pl-2 mb-2 text-xs opacity-80 italic line-clamp-3'>
                      &ldquo;{msg.selection.text}&rdquo;
                      {msg.selection.chapter && (
                        <div className='text-[10px] opacity-60 mt-0.5 not-italic'>
                          {msg.selection.chapter}
                        </div>
                      )}
                    </div>
                  )}
                  <div className='chat-markdown whitespace-pre-line' dangerouslySetInnerHTML={{ __html: renderChatMarkdown(msg.content) }} />
                </div>
              ) : (
                <div
                  className='chat-markdown prose prose-sm max-w-none'
                  dangerouslySetInnerHTML={{ __html: renderChatMarkdown(msg.content) }}
                />
              )}
            </div>
            <div className='chat-footer mt-1'>
              <button type='button' className='btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-base-content/60'
                title={msg.role === 'assistant' ? 'Delete reply' : 'Delete message'}
                aria-label={msg.role === 'assistant' ? 'Delete reply' : 'Delete message'}
                disabled={isStreaming || historyBusy}
                onClick={() => { setDeleteTarget(i); setDeleteMenu(null); setRenaming(false); }}>
                <LuEraser size={18} />
              </button>
            </div>
            {deleteTarget === i && (
              <div className='chat-footer mt-1'>
                {confirmDelete(msg.role === 'assistant' ? 'Delete this reply?' : 'Delete this message?')}
              </div>
            )}
          </div>
        ))}
        {streamingContent && (
          <div className='chat chat-start'>
            <div className='chat-bubble bg-base-200 text-base-content text-sm'>
              <div
                className='chat-markdown prose prose-sm max-w-none'
                dangerouslySetInnerHTML={{ __html: renderChatMarkdown(streamingContent) }}
              />
            </div>
          </div>
        )}
        {isStreaming && !streamingContent && !activeTool && (
          <div className='chat chat-start'>
            <div className='chat-bubble bg-base-200 text-base-content text-sm'>
              <span className='loading loading-dots loading-xs' />
            </div>
          </div>
        )}
        {activeTool && (
          <div className='flex items-center gap-2 text-xs text-base-content/50 px-1 py-1'>
            <FiSearch size={12} className='animate-pulse' />
            <span>Searching the web&hellip;</span>
          </div>
        )}
        {error && (
          <div role='alert' className='alert alert-error text-xs'>
            {error}
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Pending context preview */}
      {pendingContext && (
        <div className='border-t border-base-300 px-3 py-2 bg-base-200/50'>
          <div className='flex items-start gap-2'>
            <div className='flex-1 text-xs text-base-content/70 line-clamp-3 italic'>
              &ldquo;{pendingContext.selectedText}&rdquo;
            </div>
            <button
              className='btn btn-ghost btn-xs btn-square shrink-0'
              onClick={() => setPendingContext(null)}
            >
              <FiX size={12} />
            </button>
          </div>
        </div>
      )}

      {/* Input */}
      <div className='border-t border-base-300 px-3 py-2'>
        {hasMobileAccounts() && (
          <div className='mb-2 space-y-1'>
            <button className='btn btn-ghost btn-xs' disabled={isStreaming || handoffBusy || (!input.trim() && !pendingContext)}
              onClick={async () => {
                setHandoffBusy(true); setHandoffStatus('');
                try {
                  await invoke('open_claude_handoff', { text: claudeHandoffText(bookTitle, bookAuthor,
                    pendingContext?.chapterTitle || currentChapter, pendingContext?.selectedText || '', input) });
                  setHandoffStatus('Question copied. Paste it into a new Claude chat.');
                } catch (error) { setHandoffStatus(safeProviderError(error)); }
                finally { setHandoffBusy(false); }
              }}>Copy &amp; open Claude</button>
            <p className='text-xs opacity-60'>Copies your question, book title, and selected passage. Paste into Claude to use your subscription.</p>
            {handoffStatus && <p role='status' className='text-xs'>{handoffStatus}</p>}
          </div>
        )}
        <div className='flex items-center gap-2 rounded-lg border border-base-300 bg-base-100 px-2 py-2 focus-within:border-primary'>
          <button
            className={clsx(
              'btn btn-xs btn-circle shrink-0',
              webSearchEnabled ? 'bg-primary/20 text-primary hover:bg-primary/30 border-0' : 'btn-ghost text-base-content/40',
            )}
            onClick={() => setWebSearchEnabled(!webSearchEnabled)}
            disabled={provider === 'chatgpt'}
            title={provider === 'chatgpt' ? 'Web search is unavailable for this connection' : webSearchEnabled ? 'Disable web search' : 'Enable web search'}
          >
            <FiGlobe size={13} />
          </button>
          <textarea
            ref={inputRef}
            className='flex-1 resize-none bg-transparent text-sm outline-none min-h-[20px] max-h-[120px] placeholder:text-base-content/40'
            placeholder={pendingContext ? 'Ask Scholi about this selection…' : 'Ask Scholi about the book…'}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
            }}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={isStreaming}
          />
          {isStreaming ? (
            <button className='btn btn-xs btn-circle btn-error' onClick={handleAbort} title='Stop'>
              <FiX size={12} />
            </button>
          ) : (
            <button
              className='btn btn-xs btn-circle btn-primary'
              onClick={handleSend}
              disabled={historyBusy || deleteTarget !== null || (!input.trim() && !pendingContext)}
              title='Send'
            >
              <FiSend size={12} />
            </button>
          )}
        </div>
      </div>

      {showInspect && (
        <InspectOverlay
          provider={provider}
          modelId={modelId}
          apiKey={getKey(provider)}
          systemPrompt={buildSystemPrompt({
            bookTitle,
            bookAuthor,
            chapterTitle: currentChapter,
            chapterText: currentChapterText,
            webSearchEnabled,
          })}
          messages={agentRef.current?.state?.messages ?? chatMessagesToAgentMessages(messages, provider, modelId)}
          pendingUserMessage={buildUserMessageWithContext(
            input,
            pendingContext ? {
              selectedText: pendingContext.selectedText,
              surroundingText: pendingContext.surroundingText,
              chapterTitle: pendingContext.chapterTitle,
            } : null,
          )}
          onClose={() => setShowInspect(false)}
        />
      )}
    </div>
  );
};

export default ChatPanel;
