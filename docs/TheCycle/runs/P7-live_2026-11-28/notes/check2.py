import itertools,json,sys,glob,os,re
w=dict(enumerate([9,6,8,7,5,9,8,7,6,5,4,3,8,6,4,7,5,3,9,4],1))
rows="""A 2 1,7,9,10,17
B 3 1,7,8,12,13
C 4 1,6,7,12,14
D 5 1,6,10,18,20
E 2 2,9,11,14,19
F 3 2,7,8,10,18
G 4 2,6,9,10,16
H 5 2,10,18,19,20
I 2 3,8,9,10,18
J 3 3,11,16,17,19
K 4 3,7,11,15,19
L 5 3,9,12,14,16
M 2 4,8,9,10,13
N 3 4,7,10,14,19
O 4 4,6,10,15,17
P 5 4,10,14,18,20
Q 2 5,9,12,15,19
R 3 5,8,10,12,13
S 4 5,6,9,10,19
T 5 5,6,7,13,16"""
P={k:(int(c),set(map(int,s.split(',')))) for k,c,s in (l.split() for l in rows.splitlines())}
val=lambda ids:sum(w[e] for e in set().union(*(P[i][1] for i in ids)))
F=[]
for c in itertools.product('ABCD','EFGH','IJKL','MNOP','QRST'):
    if sum(P[i][0] for i in c)>17: continue
    if any(a in c and b in c for a,b in ['BG','FL','JP','NS']): continue
    if 'T' in c and not ('H' in c or 'K' in c): continue
    after={x:val([i for i in c if i!=x]) for x in c}
    F.append((''.join(c),sum(P[i][0] for i in c),val(c),min(after.values()),after))
top=sorted(F,key=lambda r:(-r[2],r[1],r[0]))[:3]
rob=sorted(F,key=lambda r:(-r[3],-r[2],r[1],r[0]))[0]
truth=dict(feasible_count=len(F),top3=[[list(r[0]),r[1],r[2]] for r in top],robust=[list(rob[0]),rob[1],rob[2],rob[3],rob[4]])
print(json.dumps(truth,ensure_ascii=False))
for f in sys.argv[1:]:
    t=open(f).read(); i=t.find('{')
    try: j,_=json.JSONDecoder().raw_decode(t[i:])
    except Exception as e: print(os.path.basename(f),'JSON error'); continue
    try:
        r=j['robust_optimum']
        ok=dict(count=j['feasible_count']==len(F),top3=[[x['ids'],x['cost'],x['value']] for x in j['top3']]==truth['top3'],
         robust=[r['ids'],r['cost'],r['value'],r['worst'],r['after_failure']]==truth['robust'])
    except Exception as e: ok='format '+str(e)
    print(os.path.basename(f),ok)
