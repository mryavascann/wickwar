import test from 'node:test';
import assert from 'node:assert/strict';
import { summary } from './olc.mjs';

function run(intervalSlots = 200) {
  const ticks = Array.from({length:Math.floor(60000/intervalSlots)}, (_,i) => {
    const slot=i*intervalSlots, unixTimestamp=Math.floor(slot/100);
    return {slot, unixTimestamp, bonkPublishTime:unixTimestamp-3, penguPublishTime:unixTimestamp-1};
  });
  const samples = Array.from({length:2400}, (_,i) => ({
    unixTimestamp:Math.floor(i/4), bonkPrice:[100,110,90][i%3], penguPrice:100
  }));
  const candles = Array.from({length:30}, (_,i) => ({
    candleStart:i*20, candleHigh:1.1, candleLow:0.9
  }));
  return {intervalSlots,ticks,samples,candles,startedAt:1000,endedAt:601000,errors:[]};
}
test('200 ve 50 slot özel eşikleri, diğerleri 10 dakikanın %97’sini aşağı yuvarlar', () => {
  for (const [interval, min] of [[200,290],[50,1160],[80,727],[100,582]]) {
    const r=run(interval);
    r.ticks.length=min;
    assert.match(summary(r),/^geçti/);
    r.ticks.pop();
    assert.match(summary(r),/^kaldı/);
  }
  const legacy=run();
  delete legacy.intervalSlots;
  assert.match(summary(legacy),/Tik ≥ 290/);
});
test('50 slotta ortanca 62,5 slot dahil, 63 slot hariç', () => {
  const r=run(50);
  r.ticks.pop();
  r.ticks.forEach((t,i)=>t.slot=Math.floor(i*62.5));
  const md=summary(r);
  assert.match(md,/^geçti/);
  assert.match(md,/50 slot \(0,5 sn\)/);
  assert.match(md,/Ortanca ≤ 0,625 sn/);
  r.ticks.forEach((t,i)=>t.slot=i*63);
  assert.match(summary(r),/^kaldı/);
});
test('Sınırda taze fiyat ve eş mumlar geçer', () => {
  const md=summary(run());
  assert.match(md,/^geçti/);
  assert.match(md,/180\/180/);
  assert.match(md,/200 slot.*2,00 sn/);
});
test('Her bağımsız ölçüt ve kayıp veri geçişi engeller', () => {
  for (const change of [
    r=>r.ticks.length=289, r=>r.ticks.forEach((t,i)=>t.slot=251*i),
    r=>r.ticks.at(-1).slot+=401, r=>r.ticks[0].bonkPublishTime--,
    r=>r.candles.forEach(c=>c.candleHigh=1), r=>r.samples=[],
    r=>r.interrupted=true, r=>r.lostTicks=1, r=>r.ticks=[]
  ]) {
    const r=run(); change(r);
    assert.match(summary(r),/^kaldı/);
  }
});
test('Tam %95 ve 6 saniye geçer', () => {
  const r=run();
  r.ticks.at(-1).slot+=400;
  // İlk üç mumda aşağı yönde üçer eksik karar için sabit açılış.
  r.samples.forEach((s,i)=>{ if(i%80===0) s.bonkPrice=100; });
  r.candles.slice(0,3).forEach(c=>c.candleLow=1);
  assert.match(summary(r),/^geçti[\s\S]*171\/180/);
});
