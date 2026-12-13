import React, {createRef} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {HostedSpreadsheet} from '@witqq/spreadsheet-react/hosted';
import type {HostedSpreadsheet as Grid, SpreadsheetSnapshot} from '@witqq/spreadsheet-plugins';

type Policy = 'allow' | 'remove' | 'deny' | 'replace' | 'throw';
declare global {
  interface Window {
    imagePolicy: (policy: Policy, changeNeighbor?: boolean) => {same: boolean; url?: string; error?: string; neighbor: unknown};
  }
}
const root=createRoot(document.getElementById('root')!);
const ref=createRef<Grid>();
const snapshot:SpreadsheetSnapshot={
  columns:[{id:'a',title:'A'},{id:'b',title:'B'}],
  rows:Array.from({length:40},(_,i)=>({id:String(i),cells:[String(i+1),'item']})),
  view:{decorators:[{rowId:'39',columnId:'b',imageUrl:'photo'}]},
};
const changed={...snapshot,rows:snapshot.rows.map((r,i)=>i===1?{...r,cells:['2','changed']}:r)};
window.imagePolicy=(policy,changeNeighbor)=>{
  const prior=ref.current?.engine;
  let error: string | undefined;
  const resolveImage=policy==='remove'?undefined:(id:string)=>{
    if(policy==='throw')throw new Error('Rejected image policy');
    return policy==='deny'?undefined:`https://images.test/${policy}/${id}`;
  };
  flushSync(()=>root.render(<HostedSpreadsheet ref={ref} snapshot={changeNeighbor?changed:snapshot}
    editable style={{height:220,width:520}} resolveImage={resolveImage}
    onCommand={()=>{}} onProjectionError={reason=>{error=String(reason);}}/>));
  const engine=ref.current!.engine;
  return {same:engine===prior,url:engine.getCellStore().get(39,1)?.metadata?.imageUrl as string|undefined,
    error,neighbor:engine.getCellStore().get(1,1)?.value};
};
window.imagePolicy('allow');
