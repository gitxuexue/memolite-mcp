"""Render an animated terminal-style visualization from scripts/demo.mjs actual MCP output."""
import json, sys, textwrap
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
src=Path(sys.argv[1]); dst=Path(sys.argv[2])
scenes=json.loads(src.read_text())
fontroot=Path('/usr/share/fonts/truetype/dejavu')
def font(name,size): return ImageFont.truetype(str(fontroot/name),size)
h=font('DejaVuSans-Bold.ttf',35); head=font('DejaVuSans-Bold.ttf',20); regular=font('DejaVuSans.ttf',22); mono=font('DejaVuSansMono.ttf',18); small=font('DejaVuSans.ttf',15)
frames=[]
for i,scene in enumerate(scenes):
 im=Image.new('RGB',(960,460),'#071421'); d=ImageDraw.Draw(im)
 d.rounded_rectangle((20,20,940,440),radius=26,fill='#122235',outline='#294558',width=2)
 d.rounded_rectangle((42,42,918,92),radius=14,fill='#0a1726')
 d.text((63,56),'MEMOLITE  /  ACTUAL MCP STDIO SESSION',font=head,fill='#8be8d9')
 for j,col in enumerate(('#ff7e8a','#ffc972','#5eead4')): d.ellipse((850+18*j,60,858+18*j,68),fill=col)
 d.text((63,116),f'0{i+1}  '+scene['headline'],font=h,fill='#f3f6fb')
 d.text((65,172),scene['detail'],font=regular,fill='#b7cbda')
 d.rounded_rectangle((62,225,898,362),radius=16,fill='#051321',outline='#2f5061')
 d.text((82,244),'> '+scene['call']+'(...)',font=mono,fill='#93c5fd')
 d.text((82,278),'✓ '+scene['result'],font=head,fill='#70e1c6')
 if scene.get('content'): detail=scene['content']
 elif 'id' in scene: detail='ID: '+scene['id']+'…    category: '+scene['category']
 else: detail=f"Embedding: {scene['embedding']}    SQLite storage: {scene['bytes']:,} bytes"
 for j,line in enumerate(textwrap.wrap(detail,72)):d.text((82,314+22*j),line,font=mono,fill='#d4e2ed')
 d.text((65,394),'Recorded from real local MCP calls · keyword-only mode · database persisted across sessions',font=small,fill='#8ca7bc')
 for j in range(len(scenes)):d.rounded_rectangle((680+j*54,386,720+j*54,391),radius=3,fill='#5eead4' if j==i else '#365269')
 frames.append(im.quantize())
frames[0].save(dst,save_all=True,append_images=frames[1:],duration=[3500,3500,4500,3500],loop=0,optimize=True)
print(dst, dst.stat().st_size)
