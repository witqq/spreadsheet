// SPDX-License-Identifier: BUSL-1.1
import { HostedSpreadsheet } from '../src/index';
import type { SpreadsheetDraft, SpreadsheetSnapshot, HostedSpreadsheetOptions } from '../src/index';
import { enLocale, ruLocale, lightTheme, darkTheme } from '@witqq/spreadsheet';

type Configuration = { appearance: 'light'|'dark'; locale: 'ru'|'en'; defaultColumnWidth?: number; editOnTap: boolean };
type State = { snapshot: SpreadsheetSnapshot; editable: boolean; presence: Parameters<HostedSpreadsheet['setPresence']>[0]; configuration: Configuration };
type Payload = Record<string,any>;
const sessions = new Map<string, ReturnType<typeof mount>>();
const hookNames = ['onPending','onDraftOpen','onDraftChange','onDraftClose','onDraftCancel','onDetachedDraft','onSelectionChange','onCommandError','onLink'] as const;

function mount(token: string, slot: HTMLElement, state: State) {
  const post = (event: string, body: unknown) =>
    (window as any).webkit.messageHandlers[token].postMessage({event,body}) as Promise<unknown>;
  const hooks: Partial<HostedSpreadsheetOptions> = {};
  slot.dispatchEvent(new CustomEvent('witspreadsheetconfigure',{bubbles:true,detail:{options:hooks}}));
  const pending = new Set<Promise<unknown>>();
  const track = (request: Promise<unknown>) => {
    pending.add(request);
    request.then(()=>pending.delete(request),()=>pending.delete(request));
    return request;
  };
  let draft: SpreadsheetDraft|null = null;
  let forceCommit = false;
  function style(config: Configuration) {
    return {theme:hooks.theme ?? (config.appearance==='dark'?darkTheme:lightTheme),locale:hooks.locale ?? (config.locale==='ru'?ruLocale:enLocale)};
  }
  const options: HostedSpreadsheetOptions = {
    ...state, ...style(state.configuration), editOnTap:state.configuration.editOnTap, defaultColumnWidth:state.configuration.defaultColumnWidth,
    resolveImage:hooks.resolveImage, getEditorLabel:hooks.getEditorLabel,
    beforeCommit(value) {
      if (forceCommit) return true;
      if (hooks.beforeCommit) return hooks.beforeCommit(value);
      const column=state.snapshot.columns.findIndex(c=>c.id===value.columnId);
      const row=state.snapshot.rows.find(r=>r.id===value.rowId);
      if (!row || column < 0 || (row.cells[column] ?? '') !== value.originalValue) {
        track(post('conflict',value)); return false;
      }
      return true;
    },
    onCommand:async(command,id)=>{ await track(post('command',{command,id})); },
    onReady(engine) { queueMicrotask(()=>{ if(sessions.get(token)?.sheet === sheet) {
      slot.dispatchEvent(new CustomEvent('witspreadsheetready',{bubbles:true,detail:{hosted:sheet,engine}}));
      track(post('ready',null));
    }}); },
  };
  for (const name of hookNames) {
    (options as Payload)[name]=(...args:any[])=>{
      if (name==='onDraftOpen'||name==='onDraftChange'||name==='onDetachedDraft') draft=args[0];
      if (name==='onDraftClose'||name==='onDraftCancel') draft=null;
      (hooks[name] as Function|undefined)?.(...args);
      const body = name==='onPending'?{command:args[0],id:args[1]}:
        name==='onCommandError'?{message:String(args[0]),command:args[1],id:args[2]}:args[0] ?? null;
      track(post(name,body));
    };
  }
  const sheet = new HostedSpreadsheet(slot,options);
  sheet.setPresence(state.presence);
  return {
    sheet,
    async run(action:string,args:Payload) {
      switch(action) {
        case 'update': {
          const previous=state; state=args.state;
          if(state.configuration.editOnTap!==previous.configuration.editOnTap)sheet.setEditOnTap(state.configuration.editOnTap);
          if(state.editable!==previous.editable)sheet.setEditable(state.editable);
          if(JSON.stringify(previous.snapshot)!==JSON.stringify(state.snapshot))sheet.applySnapshot(state.snapshot);
          const s=style(state.configuration);
          if(previous.configuration.defaultColumnWidth!==state.configuration.defaultColumnWidth)sheet.setDefaultColumnWidth(state.configuration.defaultColumnWidth);
          if(previous.configuration.appearance!==state.configuration.appearance)sheet.setTheme(s.theme);
          if(previous.configuration.locale!==state.configuration.locale)sheet.setLocale(s.locale);
          sheet.setPresence(state.presence); return true;
        }
        case 'select': sheet.selectCell(args.address); return true;
        case 'edit': return sheet.editCell(args.address,args.value,args.originalValue);
        case 'commit':
          forceCommit=args.force===true;
          try {return sheet.commitEditing();} finally {forceCommit=false;}
        case 'retry':return sheet.retryCommand(args.id);
        case 'discard':return sheet.discardCommand(args.id);
        case 'flush':
          await Promise.resolve();
          await Promise.allSettled([...pending]);
          if (sheet.pendingCommands.size) throw new Error('Pending spreadsheet commands require acknowledgement');
          return draft;
        case 'import': {
          const binary=atob(args.base64), bytes=Uint8Array.from(binary,ch=>ch.charCodeAt(0));
          await sheet.importExcel(bytes.buffer); return true;
        }
        case 'export':{
          const bytes=new Uint8Array(await sheet.exportExcel());
          const chunks:string[]=[];
          for(let i=0;i<bytes.length;i+=8192)chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
          return btoa(chunks.join(''));
        }
        case 'destroy':sessions.delete(token);sheet.destroy();return true;
        default:throw new Error('Unknown spreadsheet operation');
      }
    },
  };
}

export async function invoke(token:string,action:string,args:Payload) {
  if(action==='mount'){
    const slot=document.getElementById(args.slotID);
    if(!slot || sessions.has(token))throw new Error('Spreadsheet slot unavailable');
    sessions.set(token,mount(token,slot,args.state));
    return true;
  }
  const session=sessions.get(token);
  if(!session)throw new Error('Spreadsheet session unavailable');
  return session.run(action,args);
}
