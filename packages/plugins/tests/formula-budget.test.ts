import { describe, expect, it } from 'vitest';
import { FormulaBudget, FormulaComputeEngine, FormulaError, FormulaErrorType, evaluateFormula, formulaReferences, rebaseFormulaReferences } from '../src/index';

describe('calculation limits and application-supplied values', () => {
  it('keeps reference errors local and rebases independent valid operands with exact source offsets', () => {
    const cases = [
      ['=A0', '=A0'], ['=$a$000', '=$a$000'],
      ['=A999999999999999999999', '=A999999999999999999999'],
      ['=ZZZZZZZZZZZZZZZZZZ9', '=ZZZZZZZZZZZZZZZZZZ9'],
      ['="😀A1"&A0&A1', '="😀A1"&A0&A2'], ['=SUM(A0:A1)', '=SUM(A0:A2)'],
      ['=A99', '=A99'], ['=A2', '=#REF!'], ['=A1', '=A2'],
      ['=', '='], ['=A', '=A'], ['="A0"', '="A0"'], ['=#REF!+A1', '=#REF!+A2'],
    ];
    const authors = cases.map(([before]) => before);
    const columns = [{id:'a',title:'A'}, ...authors.map((_,i)=>({id:'c'+i,title:'Formula'}))];
    const row = {id:'old',cells:['7',...authors]};
    const before = {columns,rows:[row]}, proposed = {columns,rows:[{id:'new',cells:[]},row]};
    const edits = rebaseFormulaReferences(before,proposed);
    const moved = [...row.cells];
    for (const edit of edits) moved[edit.column] = edit.value;
    expect(moved).toEqual(['7',...cases.map(([,after]) => after)]);
    expect(evaluateFormula(moved[1],{getCellValue:()=>7},{bounds:{rows:2,columns:columns.length}}))
      .toMatchObject({type:FormulaErrorType.REF});
    const spans = formulaReferences('="😀A1"&A0&A1');
    expect(spans.map(ref=>['="😀A1"&A0&A1'.slice(ref.start,ref.end),ref.start])).toEqual([['A1',11]]);
    expect(() => rebaseFormulaReferences(before,{columns,rows:[row,row]})).toThrow('unique');
    expect(() => rebaseFormulaReferences({...before,columns:[{id:'',title:''}]},proposed)).toThrow('nonempty');
  });

  it('counts the formula body consistently at default and configured limits', () => {
    for (const maxLength of [4,8192,8200]) {
      const limits = {maxLength};
      const formulas = [maxLength-1,maxLength,maxLength+1].map(n=>'='+' '.repeat(n-2)+'A1');
      const columns = ['a','b','c','d'].map(id=>({id,title:id}));
      const row = {id:'old',cells:['7',...formulas]};
      const before = {columns,rows:[row],calculation:{limits}};
      const next = {...before,rows:[{id:'new',cells:[]},row]};
      const changes = rebaseFormulaReferences(before,next);
      expect(changes.map(e=>e.column)).toEqual([1,2]);
      for (const [i,raw] of formulas.entries()) {
        const source = changes.find(e=>e.column===i+1)?.value ?? raw;
        const input = new FormulaComputeEngine({limits,bounds:{rows:2,columns:4}});
        const [result] = input.recalculateAll([{row:1,col:0,value:7},{row:1,col:i+1,value:source}]);
        if (i<2) {
          expect(source).toBe(raw.slice(0,-1)+'2');
          expect(result.value).toBe(7);
        } else {
          expect(source).toBe(raw);
          expect(result.error).toEqual({type:'#NUM!',message:'Formula is too long'});
        }
      }
    }
  });

  it('rebases operand spans by identity and preserves new formulas, absolute markers and literals', () => {
    const columns = [{id:'a',title:'A'},{id:'b',title:'B'}];
    const rows = [{id:'part',cells:['1','2']},{id:'sum',cells:['=SUM($A$1:B1)&"A1"', '=A1']}];
    const before = {columns,rows};
    const swapped = {columns:[columns[1],columns[0]],rows:[
      {id:'sum',cells:['=42',rows[1].cells[0]]},{id:'part',cells:['2','1']}]};
    expect(rebaseFormulaReferences(before,swapped)).toEqual([{row:0,column:1,value:'=SUM($B$2:A2)&"A1"'}]);
    expect(rebaseFormulaReferences(before,{columns,rows:[rows[1]]})).toEqual([
      {row:0,column:0,value:'=SUM(#REF!)&"A1"'},{row:0,column:1,value:'=#REF!'}]);
  });
  it('repairs previously circular references when a cycle member becomes a constant or a different formula', () => {
    const engine = new FormulaComputeEngine();
    const cells = [{row:0,col:0,value:'=B1'}, {row:0,col:1,value:'=A1'}, {row:0,col:2,value:'=B1+1'}];
    expect(engine.recalculateAll(cells).every(result => result.error?.type === FormulaErrorType.REF)).toBe(true);
    expect(engine.cellChanged(0,0,5).map(result => result.value)).toEqual([5,6]);
    engine.recalculateAll(cells);
    expect(engine.processFormula(0,0,'=5+1').map(result => result.value)).toEqual([6,6,7]);
  });
  it('distinguishes error literals, quoted text and lazy arguments', () => {
    const resolver = { getCellValue: () => 0 };
    for (const type of Object.values(FormulaErrorType)) {
      expect(evaluateFormula('=' + type, resolver)).toMatchObject({ type });
      expect(evaluateFormula('="' + type + '"', resolver)).toBe(type);
    }
    expect(evaluateFormula('=IF(FALSE,#REF!,3)', resolver)).toBe(3);
  });

  it('computes a chain in dependency order without caching caller-specific depth errors', () => {
    const engine = new FormulaComputeEngine({ limits: { maxDepth: 8 } });
    const cells = Array.from({ length: 80 }, (_, row) => ({ row, col: 0, value: row === 79 ? 1 : '=A' + (row + 2) }));
    const results = engine.recalculateAll(cells);
    expect(results).toHaveLength(79);
    expect(results.every(result => result.value === 1)).toBe(true);
    const limited = new FormulaComputeEngine({ limits: { maxDependencyDepth: 64 } });
    const batch = limited.recalculateAll(cells);
    expect(batch.find(cell => cell.row === 0)?.error?.message).toBe('Formula dependency depth limit exceeded');
    expect(batch.find(cell => cell.row === 55)?.value).toBe(1);
    expect(limited.cellChanged(31, 0, 7).find(cell => cell.row === 0)?.value).toBe(7);
  });

  it('reserves the entire range before reading it and accumulates reads across a request', () => {
    let calls=0;
    const resolver={getCellValue:()=>{calls++;return 1;}};
    const options={budget:new FormulaBudget({maxReferences:3}),bounds:{rows:4,columns:1}};
    expect(evaluateFormula('=SUM(A1:A4)',resolver,options)).toMatchObject({type:FormulaErrorType.NUM});
    expect(calls).toBe(0);
    expect(evaluateFormula('=SUM(A1:A3)',resolver,options)).toBe(3);
    expect(evaluateFormula('=A4',resolver,options)).toMatchObject({type:FormulaErrorType.NUM});
    expect(calls).toBe(3);
  });

  it('keeps strict blank, zero and disputed cells distinct in direct references and aggregates', () => {
    const dispute=new FormulaError(FormulaErrorType.VALUE,'Awaiting agreement');
    const resolver={getCellValue:(row:number)=>[null,0,dispute][row]};
    const strict={bounds:{rows:3,columns:1},numericReferences:true};
    expect(evaluateFormula('=A1',resolver)).toBe(0);
    expect(evaluateFormula('=A1',resolver,strict)).toMatchObject({type:FormulaErrorType.VALUE});
    expect(evaluateFormula('=A2',resolver,strict)).toBe(0);
    expect(evaluateFormula('=AVERAGE(A2:A3)',resolver,strict)).toBe(dispute);
    expect(evaluateFormula('=IF(A2=0,3,A3)',resolver,strict)).toBe(3);
    expect(evaluateFormula('=A4',resolver,strict)).toMatchObject({type:FormulaErrorType.REF});
  });

  it('counts source, nested arithmetic and graph dependencies in the workbook calculator', () => {
    const options = {numericReferences:'arithmetic' as const};
    const getCellValue = (row:number) => ['hello', null, 0][row];
    for (const formula of ['=ABS(A2)+5','=ROUND(A2,0)','=ROUND(5,A2)','=ABS(IF(TRUE,A2,3))','=LEFT("abc",A2)']) {
      expect(evaluateFormula(formula,{getCellValue},options)).toMatchObject({type:'#VALUE!',message:'Empty source cell'});
    }
    expect(evaluateFormula('=ABS(A3)+5',{getCellValue},options)).toBe(5);
    expect(evaluateFormula('=ROUND(A3,0)',{getCellValue},options)).toBe(0);
    expect(evaluateFormula('=2?',{getCellValue},options)).toMatchObject({type:'#VALUE!'});
    expect(evaluateFormula('="bad',{getCellValue},options)).toMatchObject({type:'#VALUE!'});
    expect(evaluateFormula('="?"',{getCellValue},options)).toBe('?');
    expect(evaluateFormula('=UPPER(A1)',{getCellValue},options)).toBe('HELLO');
    expect(evaluateFormula('=IF(A1="hello",TRUE,FALSE)',{getCellValue},options)).toBe(true);
    expect(evaluateFormula('=A2',{getCellValue},options)).toMatchObject({type:'#VALUE!'});
    expect(evaluateFormula('=A2+2',{getCellValue},options)).toMatchObject({type:'#VALUE!'});
    expect(evaluateFormula('=A3+0,1',{getCellValue},options)).toBe(0.1);
    expect(evaluateFormula('=SUM(1,2)+0,5',{getCellValue},options)).toBe(3.5);
  });

  it('bounds source, nesting and dependency registration', () => {
    const cells=[{row:0,col:0,value:1},{row:1,col:0,value:2},{row:2,col:0,value:3},
      {row:0,col:1,value:'=SUM(A1:A3)'}];
    const workbook=new FormulaComputeEngine({limits:{maxReferences:2}});
    expect(workbook.recalculateAll(cells)).toMatchObject([{value:'#NUM!',error:{type:'#NUM!'}}]);
    expect(workbook.graph.getDirectDependencies('0:1')).toEqual([]);
    expect(evaluateFormula('=((1+2)*3)',{getCellValue:()=>null},{budget:new FormulaBudget({maxDepth:1})}))
      .toMatchObject({type:FormulaErrorType.NUM});
    expect(evaluateFormula('=1+2',{getCellValue:()=>null},{budget:new FormulaBudget({maxLength:2})}))
      .toMatchObject({type:FormulaErrorType.NUM});
  });

  it('charges existing dependency edges to the next pass and recovers after raising the budget', () => {
    let reads = 0;
    const book = new FormulaComputeEngine({limits:{maxWork:75}}, undefined, (_row,_col,value) => { reads++; return value; });
    book.setCellValue(0,0,1);
    for (let i=1;i<=12;i++) expect(book.processFormula(i,0,'=A1+1')[0].value).toBe(2);
    reads = 0;
    const failed = book.cellChanged(0,0,9);
    expect(failed).toHaveLength(12);
    expect(failed.every(r => r.error?.message === 'Formula work limit exceeded')).toBe(true);
    expect(reads).toBe(0);
    book.configure({limits:{maxWork:5000}});
    const recovered = book.cellChanged(0,0,9);
    expect(recovered).toHaveLength(12);
    expect(recovered.every(r => r.value === 10)).toBe(true);
  });

  it('aggregates an ordinary large range without a function argument per cell', () => {
    expect(evaluateFormula('=MAX(A1:A150000)',{getCellValue:r=>r},{bounds:{rows:150000,columns:1}})).toBe(149999);
  });

  it('reports the original spans of references, including mixed absolute addresses', () => {
    const source='=IF(a1=0,"B2",SUM($C$1:C3))';
    expect(formulaReferences(source)).toEqual([
      {start:4,end:6,text:'a1',row:0,col:0,absoluteRow:false,absoluteCol:false},
      {start:18,end:22,text:'$C$1',row:0,col:2,absoluteRow:true,absoluteCol:true},
      {start:23,end:25,text:'C3',row:2,col:2,absoluteRow:false,absoluteCol:false},
    ]);
    expect(formulaReferences('=LOG10(A1)&"A3"').map(r=>r.text)).toEqual(['A1']);
  });
});
