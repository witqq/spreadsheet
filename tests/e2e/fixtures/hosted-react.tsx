import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HostedSpreadsheet } from '@witqq/spreadsheet-react/hosted';
import type { HostedSpreadsheet as Grid, SpreadsheetSnapshot } from '@witqq/spreadsheet-plugins';

function Client() {
  const ref = useRef<Grid>(null);
  const [revision, setRevision] = useState(1);
  const [open, setOpen] = useState(true);
  const [received, setReceived] = useState('');
  const [notice, setNotice] = useState<unknown>(null);
  const [delayed,setDelayed] = useState(false);
  const release = useRef<() => void>(()=>{});
  const [rerender, refresh] = useState(0);
  const widths = [150, 96, -1];
  const [snapshot, setSnapshot] = useState<SpreadsheetSnapshot>({
    columns: [{id:'quantity',title:'Quantity'},{id:'total',title:'Total'}],
    rows:[{id:'one',cells:['3','=A1*2']}],view:{widths:[{columnId:'total',pixels:122}]},
  });
  const [baseline] = useState<SpreadsheetSnapshot>({
    columns:snapshot.columns, rows:[{id:'one',cells:['2','=A1*2']}],view:snapshot.view,
  });
  return <>
    <button onClick={()=>{setDelayed(true);setSnapshot(baseline);}}>Start delayed write</button>
    <button onClick={()=>refresh(rerender+1)}>Presence</button>
    <button onClick={()=>{release.current();}}>Accept</button>
    <button onClick={()=>{setDelayed(false);refresh(rerender+1);}}>Same snapshot</button>
    <button onClick={()=>{setDelayed(false);setSnapshot({...baseline,rows:[{id:'one',cells:['2','=A1*3']}]});}}>Combined snapshot</button>
    <button onClick={()=>{const engine=ref.current!.engine;setReceived(JSON.stringify([engine.getCell(0,0)?.value,engine.getCell(0,1)?.value]));}}>Read cells</button>
    <button onClick={()=>{setNotice(null);setRevision(2);setSnapshot({...snapshot,rows:[{id:'one',cells:['3','=A1*3']}]});}}>Refresh</button>
    <button onClick={()=>setRevision(3)}>Reject update</button>
    <button onClick={()=>setOpen(false)}>Close</button>
    <span role="alert">{String(notice ?? '')}</span>
    <output>{received}</output>
    {open && <HostedSpreadsheet ref={ref} snapshot={snapshot} editable editOnTap={revision===2} defaultColumnWidth={widths[revision-1]} style={{height:220,width:520}}
      onProjectionError={setNotice}
      onCommand={async (command,id)=>{
        if(command.type!=='setCells') return;
        if(delayed) await new Promise<void>(resolve=>{release.current=resolve;});
        else setSnapshot({...snapshot,rows:[{id:'one',cells:[command.edits[0].value,snapshot.rows[0].cells[1]]}]});
        setReceived(JSON.stringify({revision,id,edits:command.edits}));
      }}
      presence={[{clientId:'peer',name:rerender?'Lee':'Sam',color:'#5859ac',rowId:'one',columnId:'quantity',
        endRowId:'one',endColumnId:'total'}]}/>}
  </>;
}

createRoot(document.getElementById('root')!).render(<Client/>);
