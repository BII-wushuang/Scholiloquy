import { expect, it, vi } from 'vitest';
import type { AppService } from '../../types/system';
import type { Book } from '../../types/book';
import { syncDrive } from '../../services/iCloudSync';
import { editConversation, loadMessages } from '../../services/pi/chatPersistence';

const disk = vi.hoisted(() => ({
  files: new Map<string,string>(), cloud: new Map<string,string>(), assets: new Set<string>(),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 1 },
  exists: async (p: string) => disk.files.has(p),
  readTextFile: async (p: string) => disk.files.get(p),
  writeTextFile: async (p: string, data: string) => disk.files.set(p,data),
  mkdir: async () => {},
  remove: async (p: string) => disk.files.delete(p),
  rename: async (from: string, to: string) => { disk.files.set(to,disk.files.get(from)!); disk.files.delete(from); },
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, arg: {name?: string; content?: string; upload?: boolean; hash?: string; filename?: string}) => {
    if (cmd === 'icloud_records') {
      if (!arg.name) return JSON.stringify([...disk.cloud.keys()]);
      if (arg.content) disk.cloud.set(arg.name,arg.content);
      return disk.cloud.get(arg.name);
    }
    const path = arg.hash + '/' + arg.filename;
    if (arg.upload) disk.assets.add(path);
    else {
      if (!disk.assets.has(path)) throw new Error('File is pending');
      disk.files.set(path, 'book bytes');
    }
  },
}));
const hash = '0123456789abcdef0123456789abcdef';
const app = {
  resolveFilePath: async () => '/library/Marginalia/Books',
  loadLibraryBooks: async () => JSON.parse(disk.files.get('library.json') ?? '[]'),
  exists: async (p: string) => disk.files.has(p),
  createDir: async () => {},
  readFile: async (p: string) => disk.files.get(p),
  writeFile: async (p: string, _base: string, data: string) => disk.files.set(p,data),
} as unknown as AppService;

it('syncs a library between two devices, merges offline changes and propagates deletions', async () => {
  const a = new Map<string,string>(), b = new Map<string,string>();
  function switchDevice(files: Map<string,string>, id: string) {
    disk.files = files;
    vi.stubGlobal('localStorage',{getItem: () => id, setItem: () => {}});
  }
  const mac = () => switchDevice(a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const ipad = () => switchDevice(b, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  const book: Book = { hash, format:'EPUB', title:'Example', author:'Author', createdAt:1, updatedAt:2 };
  const config = hash + '/config.json';
  try {
    mac();
    a.set('library.json',JSON.stringify([{...book, filePath:'/private/path', url:'file:///private/path'}]));
    a.set(hash+'/Example.epub','book bytes');
    a.set(config, JSON.stringify({ location:'chapter2', updatedAt:2 }));
    a.set('settings.json','PRIVATE-CREDENTIAL-FIXTURE');
    await editConversation(hash,'test',{type:'append',newChat:true,message:{role:'user',content:'Question',timestamp:1}});
    await editConversation(hash,'test',{type:'append',newChat:false,message:{role:'assistant',content:'Reply',timestamp:2}});
    await syncDrive(app,true);
    expect([...disk.cloud.values()].join('')).not.toMatch(/private\/path|PRIVATE-CREDENTIAL/);
    ipad();
    // iCloud can deliver the metadata before the book file.
    disk.assets.delete(hash + '/Example.epub');
    await expect(syncDrive(app,true)).rejects.toThrow('File is pending');
    expect(b.has('library.json')).toBe(false);
    disk.assets.add(hash + '/Example.epub');
    await syncDrive(app,true);
    expect(b.get(hash+'/Example.epub')).toBe('book bytes');
    expect(JSON.parse(b.get(config)!).location).toBe('chapter2');
    expect((await loadMessages(hash,'test')).map(m=>m.content)).toEqual(['Question','Reply']);
    b.set(config, JSON.stringify({location:'chapter1',updatedAt:5,booknotes:[{id:'ipad',updatedAt:5}]}));
    await editConversation(hash,'test',{type:'delete-message',index:1,expected:await loadMessages(hash,'test')});
    mac();
    a.set(config, JSON.stringify({location:'chapter2',updatedAt:4,booknotes:[{id:'mac',updatedAt:4}]}));
    await syncDrive(app,true);
    ipad();
    await syncDrive(app,true);
    mac();
    await syncDrive(app,true);
    expect(JSON.parse(a.get(config)!).location).toBe('chapter1');
    expect(JSON.parse(a.get(config)!).booknotes.map((n:{id:string})=>n.id).sort()).toEqual(['ipad','mac']);
    expect((await loadMessages(hash,'test')).map(m=>m.content)).toEqual(['Question']);
    await editConversation(hash,'test',{type:'delete-chat'});
    await syncDrive(app,false);
    ipad();
    await syncDrive(app,true);
    expect(await loadMessages(hash,'test')).toEqual([]);
    expect(await syncDrive(app,true)).toBe(false);
    const removedAt = Date.now();
    b.set('library.json', JSON.stringify([{...book, deletedAt:removedAt, updatedAt:removedAt}]));
    await syncDrive(app,true);
    mac();
    await syncDrive(app,true);
    expect(JSON.parse(a.get('library.json')!)[0].deletedAt).toBe(removedAt);
  } finally { vi.unstubAllGlobals(); }
});
