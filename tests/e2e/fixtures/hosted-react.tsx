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
  const widths = [150, 96, -1];
  const [snapshot, setSnapshot] = useState<SpreadsheetSnapshot>({
    columns: [{id:'quantity',title:'Quantity'},{id:'total',title:'Total'}],
    rows:[{id:'one',cells:['3','=A1*2']}],view:{widths:[{columnId:'total',pixels:122}]},
  });
  return <>
    <button onClick={()=>{setNotice(null);setRevision(2);setSnapshot({...snapshot,rows:[{id:'one',cells:['3','=A1*3']}]});}}>Refresh</button>
    <button onClick={()=>setRevision(3)}>Reject update</button>
    <button onClick={()=>setOpen(false)}>Close</button>
    <span role="alert">{String(notice ?? '')}</span>
    <output>{received}</output>
    {open && <HostedSpreadsheet ref={ref} snapshot={snapshot} editable editOnTap={revision===2} defaultColumnWidth={widths[revision-1]} style={{height:220,width:520}}
      onProjectionError={setNotice}
      onCommand={(command,id)=>{ if(command.type==='setCells') setReceived(JSON.stringify({revision,id,edits:command.edits})); }}
      presence={[{clientId:'peer',name:'Sam',color:'#5859ac',rowId:'one',columnId:'quantity',
        endRowId:'one',endColumnId:'total'}]}/>}
  </>;
}

createRoot(document.getElementById('root')!).render(<Client/>);
