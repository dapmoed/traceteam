from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
 for engine in [pw.webkit,pw.chromium]:
  b=engine.launch()
  for w in [375,390,430]:
   p=b.new_page(viewport=dict(width=w,height=844),is_mobile=True,has_touch=True,locale='ru-RU')
   p.goto('http://localhost:15469/?phone=1',wait_until='networkidle')
   print(engine.name,w,p.evaluate("""()=>[innerWidth,document.documentElement.scrollWidth,...['phone-person-select','phone-day-today','phone-exact-day'].map(id=>{let r=document.querySelector('[data-testid='+id+']').getBoundingClientRect();return [id,r.left,r.right,r.height]})]"""))
   p.close()
  b.close()
 b=pw.chromium.launch()
 p=b.new_page(viewport=dict(width=1024,height=640))
 p.goto('http://localhost:15469/?history=3y',wait_until='networkidle')
 p.get_by_test_id('nav-analytics').click()
 for date in ['2026-12-07','2025-12-14','2023-12-15','toggle','toggle']*4:
  print(date,p.evaluate("""async date=>{let el=document.querySelector('[data-testid=analytics-period-from]');let t=performance.now();if(date=='toggle')document.querySelector('[data-testid=timeline-numbers-toggle]').click();else{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,date);el.dispatchEvent(new Event('input',{bubbles:true}))}await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return [Math.round(performance.now()-t),document.querySelectorAll('*').length,document.querySelectorAll('circle').length,document.querySelectorAll('.an-table-numbers tbody tr').length]}""",date))
 b.close()
