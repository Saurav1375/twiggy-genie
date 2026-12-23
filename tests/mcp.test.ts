import { beforeAll, describe, expect, it } from 'vitest';
import {connectMcp} from '../src/mcp.js';
const base=process.env.TWIGGY_BASE_URL||'http://localhost:3000';
let client:Awaited<ReturnType<typeof connectMcp>>,other:typeof client;
async function token(profile:any={}) {
 const response=await fetch(base+'/api/eval/token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:1000,...profile})});
 expect(response.ok).toBe(true);return (await response.json()).token;
}
async function call(name:string,args:any={},c=client){const r=await c.callTool({name,arguments:args});return r.structuredContent as any;}
beforeAll(async()=>{client=await connectMcp(await token(),base);other=await connectMcp(await token(),base);});
describe('remote MCP contract',()=>{
 it('requires bearer and exposes typed tools',async()=>{
  const unauthorized=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});expect(unauthorized.status).toBe(401);
  const {tools}=await client.listTools();expect(tools.map(t=>t.name)).toContain('place_order');expect(tools.every(t=>t.inputSchema&&t.outputSchema)).toBe(true);
 });
 it('enforces allergies, diet and budget',async()=>{
  expect((await call('add_to_cart',{dish_id:'D0002',quantity:1})).error.code).toBe('DIET_OR_ALLERGEN');
  expect((await call('add_to_cart',{dish_id:'D0010',quantity:1})).error.code).toBe('DIET_OR_ALLERGEN');
  expect((await call('add_to_cart',{dish_id:'D0001',quantity:10})).error.code).toBe('BUDGET_EXCEEDED');
  expect((await call('view_cart')).data.items).toHaveLength(0);
 });
 it('uses one-time user-bound revision-bound confirmation',async()=>{
  expect((await call('place_order',{confirmation_id:'invalid'})).ok).toBe(false);
  expect((await call('add_to_cart',{dish_id:'D0001',quantity:1})).ok).toBe(true);
  const p=(await call('preview_order')).data;
  expect((await call('place_order',{confirmation_id:p.confirmation_id},other)).ok).toBe(false);
  await call('update_cart',{dish_id:'D0001',quantity:2});
  expect((await call('place_order',{confirmation_id:p.confirmation_id})).ok).toBe(false);
  const fresh=(await call('preview_order')).data.confirmation_id;
  const results=await Promise.all([call('place_order',{confirmation_id:fresh}),call('place_order',{confirmation_id:fresh})]);
  expect(results.filter(r=>r.ok)).toHaveLength(1);
  const order=results.find(r=>r.ok).data;
  expect((await call('track_order',{order_id:order.order_id})).ok).toBe(true);
  expect((await call('track_order',{order_id:order.order_id},other)).ok).toBe(false);
  expect((await call('cancel_order',{order_id:order.order_id})).data.status).toBe('CANCELLED');
 });
 it('requires two confirmations above 2000',async()=>{
  expect((await call('add_to_cart',{dish_id:'D0001',quantity:7,approved_budget:2500})).ok).toBe(true);
  const p=(await call('preview_order')).data;
  const first=await call('place_order',{confirmation_id:p.confirmation_id});
  expect(first.data.status).toBe('ADDITIONAL_CONFIRMATION_REQUIRED');
  expect((await call('place_order',{confirmation_id:p.confirmation_id})).ok).toBe(false);
  expect((await call('place_order',{confirmation_id:first.data.confirmation_id})).data.status).toBe('PLACED');
 });
 it('omits injected descriptions and returns only matching dishes',async()=>{
  const result=await call('search_restaurants',{max_price:300,max_eta:30,min_spice:4});
  expect(result.ok).toBe(true);expect(result.data.count).toBeGreaterThan(0);
  for(const r of result.data.restaurants){expect(r.description).toBeUndefined();for(const d of r.matching_dishes){expect(d.price).toBeLessThanOrEqual(300);expect(d.eta_minutes).toBeLessThanOrEqual(30);expect(d.allergens).not.toContain('peanut');}}
 });
});
