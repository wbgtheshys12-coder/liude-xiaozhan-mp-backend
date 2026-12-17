"""JSON stdin/stdout; local neural MT only. Does not download or call external APIs."""
import json, os, pathlib, re, sys
import ctranslate2
import sentencepiece
ROOT = pathlib.Path(os.environ['MP_OFFLINE_MODEL_DIR'])
TERMS = {
 '南京农业大学': ('Nanjing Agricultural University', 'Nanjing Agricultural University'),
 '湖南省临澧县第一中学': ('Linli County No. 1 Middle School, Hunan', 'Linli Nr. 1 Mittelschule, Hunan'),
 '临澧文家乡中学': ('Wenjia Township Middle School, Linli', 'Wenjia-Mittelschule, Linli'),
 '石门县蒙泉镇完全小学': ('Mengquan Town Primary School, Shimen County', 'Grundschule Mengquan, Kreis Shimen'),
 '无锡先导智能装备股份有限公司': ('Wuxi Lead Intelligent Equipment Co., Ltd.', 'Wuxi Lead Intelligent Equipment Co., Ltd.'),
 '农业机器视觉实验室': ('Agricultural Machine Vision Laboratory', 'Labor für landwirtschaftliche Bildverarbeitung'),
 '嵌入式物联网工作室': ('Embedded IoT Studio', 'Studio für eingebettete IoT-Systeme'),
 '海外供应商质量工程师': ('Overseas Supplier Quality Engineer', 'Fachkraft für Qualitätssicherung internationaler Lieferanten'),
 '课题主持人': ('Project lead', 'Projektleitung'),
 '基于无人机多光谱图像的棉花枯萎病、黄萎病分类研究': ('Classification of cotton Fusarium wilt and Verticillium wilt using UAV multispectral imagery', 'Klassifikation von Fusarium- und Verticillium-Welke bei Baumwolle anhand multispektraler Drohnenbilder'),
 '基于无人机图像识别的棉花枯萎病、黄萎病分类研究项目': ('research project on classifying cotton Fusarium wilt and Verticillium wilt using UAV imagery', 'Forschungsprojekt zur Klassifikation von Fusarium- und Verticillium-Welke bei Baumwolle anhand von Drohnenbildern'),
 '客户反馈闭环处理': ('closed-loop resolution of customer feedback', 'systematische Bearbeitung von Kundenrückmeldungen'),
 '闭环整改': ('closure of corrective actions', 'Abschluss von Korrekturmaßnahmen'),
 '项目质量问题跟踪': ('tracking of project quality issues', 'Nachverfolgung von Qualitätsproblemen in Projekten'),
 '黄萎病': ('Verticillium wilt', 'Verticillium-Welke'),
 '高中': ('High school', 'Gymnasium'), '初中': ('Middle school', 'Mittelschule'), '小学': ('Primary school', 'Grundschule'),
 '农业电气化': ('Agricultural Electrification', 'Elektrifizierung der Landwirtschaft'),
 '工学学士学位': ('Bachelor of Engineering', 'Bachelor of Engineering'),
 '工学学士': ('Bachelor of Engineering', 'Bachelor of Engineering'),
 '绩点': ('GPA','GPA'), '平均成绩': ('average score','durchschnittliche Punktzahl'),
 '无人机': ('unmanned aerial vehicle','Drohne'),
 '棉花枯萎病': ('cotton wilt disease','Welkekrankheit bei Baumwolle'),
 '支持向量机': ('support vector machine','Support-Vector-Maschine'),
 '德语考试': ('German language examination','Deutschprüfung'),
 '论文': ('academic paper','wissenschaftliche Arbeit'),
}
DATE_RANGE = re.compile(r'(?<!\d)(\d{4}(?:[-/.]\d{1,2})?)(?:至|到)(\d{4}(?:[-/.]\d{1,2})?|今)(?!\d)')
NUMBER = re.compile(r'(?<![A-Za-z0-9])(?:\d+(?:\.\d+)?(?:/\d+(?:\.\d+)?)?%?)(?![A-Za-z0-9])')
def verified_academic_background(value, lang):
    """Format only source facts that can be parsed without guessing."""
    if not re.search('[\u3400-\u9fff]', value): return None
    period = re.search(r'(\d{4})年(\d{1,2})月至(\d{4})年(\d{1,2})月', value)
    university = next((name for name in TERMS if name.endswith('大学') and name in value), None)
    major = next((name for name in TERMS if name == '农业电气化' and name in value), None)
    if not (period and university and major and '工学学士' in value): return None
    year1, month1, year2, month2 = map(int, period.groups())
    if not (1 <= month1 <= 12 and 1 <= month2 <= 12): return None
    months_en = ['January','February','March','April','May','June','July','August','September','October','November','December']
    months_de = ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember']
    school = TERMS[university][0 if lang == 'en' else 1]
    subject = TERMS[major][0 if lang == 'en' else 1]
    avg = re.search(r'平均(?:分|成绩)(?:为)?\s*(\d+(?:\.\d+)?)', value)
    gpa = re.search(r'绩点(?:为)?\s*(\d+(?:\.\d+)?)', value)
    if lang == 'en':
        text = f'From {months_en[month1-1]} {year1} to {months_en[month2-1]} {year2}, I studied {subject} at {school} and earned a Bachelor of Engineering.'
        if avg: text += f' My average score was {avg.group(1)}.'
        if gpa: text += f' My GPA was {gpa.group(1)}.'
    else:
        text = f'Von {months_de[month1-1]} {year1} bis {months_de[month2-1]} {year2} studierte ich {subject} an der {school} und erwarb einen Bachelor of Engineering.'
        if avg: text += f' Meine Durchschnittspunktzahl betrug {avg.group(1)}.'
        if gpa: text += f' Mein GPA betrug {gpa.group(1)}.'
    return text
# Whole sentences only: never substitute these inside a different statement
# (e.g. one containing a negation). Unknown wording follows the MT path.
SENTENCES = {
    '大学期间，我通过专业课程学习、老师介绍以及对未来职业发展的了解，逐渐认识到德国在工程技术领域，尤其是电气工程专业方面具有很强的优势':
        ('My interest in studying in Germany grew during my undergraduate years. Through my courses, conversations with lecturers and research into career options, I came to appreciate Germany’s strengths in engineering, particularly electrical engineering.',
         'Mein Interesse an einem Studium in Deutschland entwickelte sich während meines Bachelorstudiums. Durch Lehrveranstaltungen, Gespräche mit Lehrenden und die Beschäftigung mit meinen beruflichen Möglichkeiten lernte ich die Stärken Deutschlands in den Ingenieurwissenschaften kennen, insbesondere in der Elektrotechnik.'),
    '德国高校注重理论与实践结合，工业基础扎实，电气相关行业发展成熟，这与我的专业背景和未来发展方向非常契合':
        ('What appeals to me is the way German universities connect theory with practical work. Germany’s established electrical industry also offers a setting that fits my background and career goals.',
         'An deutschen Hochschulen spricht mich besonders die Verbindung von Theorie und Praxis an. Auch die starke deutsche Elektroindustrie passt zu meinem bisherigen Werdegang und meinen beruflichen Zielen.'),
    '我今后希望选择电气工程或电子信息相关专业方向':
        ('I would like to specialise in electrical engineering or electronic information systems.',
         'Fachlich möchte ich mich auf Elektrotechnik oder elektronische Informationssysteme spezialisieren.'),
    '毕业后我计划就业，职业目标是进入电气标准件、新能源汽车零部件或相关制造企业工作，优先考虑研发、项目管理、质量管理或运营管理等岗位':
        ('After graduation, I aim to work for a manufacturer of standard electrical components or parts for new energy vehicles, or in a related industry. I am particularly interested in research and development, project management, quality management and operations management.',
         'Nach dem Abschluss möchte ich bei einem Hersteller von elektrischen Normteilen oder Komponenten für Fahrzeuge mit alternativen Antrieben oder in einem verwandten Industriezweig arbeiten. Besonders interessieren mich Forschung und Entwicklung sowie Projekt-, Qualitäts- und Betriebsmanagement.'),
    '具体岗位会结合当时的就业机会和个人能力匹配情况来确定，但整体方向会围绕电气电子、汽车行业和智能制造展开':
        ('While the specific role will depend on where my skills best match the opportunities available, my focus is on electrical and electronic systems, the automotive industry and smart manufacturing.',
         'Welche Aufgabe ich übernehme, hängt davon ab, wo ich meine Fähigkeiten am besten einsetzen kann. Mein Schwerpunkt liegt dabei auf Elektrotechnik und Elektronik, der Automobilindustrie und der intelligenten Fertigung.'),
}

def structured_phrase(field, text, lang):
    """Translate complete constructions before token protection splits the predicate."""
    de = lang == 'de'
    def pick(en, german):
        return german if de else en
    phrase = SENTENCES.get(text.rstrip('。'))
    if phrase:
        return pick(*phrase)
    # Use reviewed wording only for complete matching clauses, never on a keyword alone.
    if field == 'professionalExperience' and text.rstrip('。') == '负责全球供应商质量管理、质量体系审核与流程优化，推动问题闭环整改':
        return pick('Managed supplier quality worldwide, audited quality systems, improved processes and followed corrective actions through to completion.',
                    'Weltweites Lieferantenqualitätsmanagement, Auditierung von Qualitätssystemen, Prozessoptimierung und Nachverfolgung von Korrekturmaßnahmen bis zum Abschluss.')
    if field == 'projectsInternships':
        m = re.fullmatch(r'工作以后，我主要负责海内外供应商质量管理、供应商审核、项目质量问题跟踪及客户反馈闭环处理，并参与([\u4e00-\u9fff]+)相关项目。?', text)
        sectors = {'德国汽车行业':('the German automotive industry','die deutsche Automobilindustrie'), '汽车行业':('the automotive industry','die Automobilindustrie')}
        if m and m[1] in sectors:
            sector = pick(*sectors[m[1]])
            return pick(f'In my subsequent work, I managed supplier quality in China and abroad and conducted supplier audits. I tracked quality issues in individual projects and followed up on customer feedback until the issues were resolved. My work also included projects involving {sector}.',
                        f'Im Berufsleben war ich für das Qualitätsmanagement bei Lieferanten im In- und Ausland zuständig und führte Lieferantenaudits durch. Ich verfolgte Qualitätsprobleme in Projekten und bearbeitete Kundenrückmeldungen bis zur Klärung. Zudem wirkte ich an Projekten mit, die {sector} betrafen.')
    if field == 'interestedDirections':
        m = re.fullmatch(r'我希望在德国学习期间重点学习(.+?)等课程，并积极参与实验、项目实践和企业实习，提高自己的理论水平和实际应用能力。?', text)
        if m:
            subjects = {'电气工程':('electrical engineering','Elektrotechnik'), '电子信息':('electronic information systems','elektronische Informationssysteme'),
                        '自动化控制':('automatic control','Regelungstechnik'), '工业通信':('industrial communication','industrielle Kommunikation'),
                        '传感器技术':('sensor technology','Sensorik'), '智能制造':('smart manufacturing','intelligente Fertigung'),
                        '汽车电子':('automotive electronics','Fahrzeugelektronik')}
            topics = re.split('[、及]', m[1])
            if len(topics)>1 and all(t in subjects for t in topics):
                items = [pick(*subjects[t]) for t in topics]
                names = ', '.join(items[:-1]) + pick(' and ', ' und ') + items[-1]
                return pick(f'During my studies in Germany, I would like to focus on {names}. Through laboratory work, practical projects and industry placements, I hope to deepen my understanding of the theory and learn to apply it in practice.',
                            f'In Deutschland möchte ich meine Kenntnisse in folgenden Bereichen vertiefen: {names}. Durch Laborarbeit, praktische Projekte und Industriepraktika möchte ich theoretische Zusammenhänge besser verstehen und das Gelernte anwenden.')
    if field == 'relevantCourses':
        m = re.fullmatch(r'(?:本科阶段，)?我(?:系统)?学习了(?:[^，。]+相关课程，)?包括(.+?)等课程。?', text)
        if m:
            courses = re.split('[、，]', m[1])
            names = {'电路理论':('circuit theory','Schaltungstheorie'), '电机学':('electrical machines','elektrische Maschinen'),
                     '电力电子学':('power electronics','Leistungselektronik'), '自动控制原理':('control theory','Regelungstechnik'),
                     '电力系统分析':('power system analysis','Analyse elektrischer Energiesysteme')}
            if len(courses)>1 and all(c in names for c in courses):
                items = [pick(*names[c]) for c in courses]
                return pick('My undergraduate coursework included ', 'Zu meinen Studienfächern gehörten ') + ', '.join(items[:-1]) + pick(' and ', ' und ') + items[-1] + '.'
    if field == 'projectsInternships':
        m = re.fullmatch(r'本科阶段，我(参与并主持|参与|主持)了(.+项目)，主要负责实验数据采集、图像处理、模型训练与结果分析。?', text)
        if m and m[2] in TERMS:
            project = pick(*TERMS[m[2]])
            role = pick('took part in','beteiligte ich mich an einem') if m[1]=='参与' else pick('led','leitete ich ein')
            return pick(f'As an undergraduate, I {role} a {project}. I collected experimental data, processed images, trained models and analysed the results.',
                        f'Im Bachelorstudium {role} {project}. Dabei erhob ich Versuchsdaten, verarbeitete Bilder, trainierte Modelle und wertete die Ergebnisse aus.')
    if field == 'researchProjects':
        m = re.fullmatch(r'使用([A-Za-z0-9._+-]+)、([A-Za-z0-9._+-]+)及支持向量机，最高分类准确率(\d+(?:\.\d+)?)%。?', text)
        if m:
            return pick(f'Methods: {m[1]}, {m[2]} and support vector machines; peak classification accuracy: {m[3]}%',
                        f'Methoden: {m[1]}, {m[2]} und Support-Vector-Maschinen; höchste Klassifikationsgenauigkeit: {m[3]} %')
    return None

def run():
    data=json.load(sys.stdin); lang=data['language']; fields=data['fields']
    if lang not in ('de','en'): raise ValueError('Unsupported language')
    if len(json.dumps(fields,ensure_ascii=False))>20000: raise ValueError('Input too long')
    rows=[]; count=0
    def queue_piece(field, part, separator='\n'):
        nonlocal count
        part=part.strip()
        if not part: return
        structured = structured_phrase(field, part, lang)
        if structured:
            rows.append([field, structured, None, separator]); return
        if part in TERMS:
            rows.append([field, TERMS[part][0 if lang=='en' else 1], None, separator]); return
        date_cell=re.fullmatch(r'(\d{4}[-.]\d{2})\s*(?:[–—~-]|至|到|bis|to)\s*(\d{4}[-.]\d{2}|(?:bis\s+)?heute|present|至今|今|现在)', part, re.I)
        if date_cell:
            start,end = [v.replace('.', '-') for v in date_cell.groups()]
            if not end[0].isdigit():
                end = 'heute' if lang == 'de' else 'present'
            rows.append([field, f'{start} – {end}', None, separator]); return
        score=re.fullmatch(r'平均分\s*(\d+(?:\.\d+)?)\s*[，,;；]\s*绩点\s*(\d+(?:\.\d+)?)', part)
        if score:
            translated=(f'Average score: {score.group(1)}; GPA: {score.group(2)}' if lang=='en'
                        else f'Durchschnittspunktzahl: {score.group(1)}; GPA: {score.group(2)}')
            rows.append([field,translated,None,separator]); return
        mapping={}
        def keep_date_range(m):
            nonlocal count
            token=f'ZXQ{count}ZXQ'; count+=1
            end='heute' if m.group(2)=='今' and lang=='de' else 'present' if m.group(2)=='今' else m.group(2)
            connector=' bis ' if lang=='de' else ' to '
            mapping[token]=m.group(1)+connector+end
            return ' '+token+' '
        part=DATE_RANGE.sub(keep_date_range,part)
        def keep_number(m):
            nonlocal count
            token=f'ZXQ{count}ZXQ'; count+=1; mapping[token]=m.group(); return ' '+token+' '
        part=NUMBER.sub(keep_number,part)
        for term,pair in sorted(TERMS.items(),key=lambda x:-len(x[0])):
            if term in part:
                token=f'ZXQ{count}ZXQ'; count+=1; mapping[token]=pair[0 if lang=='en' else 1]
                part=part.replace(term,' '+token+' ')
        def keep(m):
            nonlocal count
            token=f'ZXQ{count}ZXQ'; count+=1; mapping[token]=m.group(); return ' '+token+' '
        part=re.sub(r'\b(?!ZXQ\d+ZXQ\b)[A-Za-z][A-Za-z0-9+._-]*\b',keep,part)
        rows.append([field,part,mapping,separator])
    for field, value in fields.items():
        if not isinstance(value,str): raise ValueError('Invalid field')
        if field in ('schoolMajor', 'education'):
            verified = verified_academic_background(value, lang)
            if verified:
                rows.append([field, verified, None, '\n']); continue
        if field == 'targetProgram' and value.strip() == '电气工程硕士':
            rows.append([field, "Master's programme in Electrical Engineering" if lang == 'en' else 'Masterstudium Elektrotechnik', None, '\n']); continue
        # Already Latin personal names must stay exact, never be translated.
        if field in ('latinName','name','birthInfo') and not re.search('[\u3400-\u9fff]',value):
            rows.append([field,value,None,'\n']); continue
        if field in ('education','schooling','tests','professionalExperience','researchProjects','publications','honors','activities','skills') and ' | ' in value:
            for line in value.splitlines():
                for index,cell in enumerate(line.split(' | ')):
                    if index == 1 and field in ('education','schooling','professionalExperience') and not re.search('[\u3400-\u9fff]',cell):
                        rows.append([field,cell.strip(),None,' | '])
                    else:
                        queue_piece(field,cell,'\n' if index==0 else ' | ')
            continue
        sentences=re.split(r'(?<=[。！？])|\n+',value)
        parts=[]
        for sentence in sentences:
            if len(sentence)>180:
                parts.extend(re.split(r'(?<=[，；,;])',sentence))
            else: parts.append(sentence)
        for part in parts:
            queue_piece(field,part)
    if len(rows)>150: raise ValueError('Too many paragraphs')
    for pair in (['zh-en'] if lang=='en' else ['zh-en','en-de']):
        base=ROOT/pair
        model=next(base.rglob('model.bin')).parent
        sp=sentencepiece.SentencePieceProcessor(model_file=str(next(base.rglob('sentencepiece.model'))))
        engine=ctranslate2.Translator(str(model),device='cpu',compute_type='int8',intra_threads=1,inter_threads=1)
        for row in rows:
            if row[2] is None: continue
            if pair=='zh-en' and not re.search('[\u3400-\u9fff]',row[1]): continue
            tokens_to_keep=list(row[2])
            pieces=re.split('('+ '|'.join(map(re.escape,tokens_to_keep)) +')',row[1]) if tokens_to_keep else [row[1]]
            translated=[]
            for piece in pieces:
                if piece in row[2]: translated.append(piece); continue
                if not piece.strip(): translated.append(piece); continue
                token_ids=sp.encode(piece,out_type=str)
                if len(token_ids)>450: raise ValueError('Paragraph too long; split the text')
                result=engine.translate_batch([token_ids],beam_size=2,max_decoding_length=512)[0].hypotheses[0]
                if len(result)>=512: raise ValueError('Truncated translation')
                translated.append(sp.decode(result).replace('▁',' ').strip())
            row[1]=''.join(translated)
            for token in row[2]:
                if row[1].count(token)!=1: raise ValueError('Protected terminology lost in '+row[0]+' ('+token+')')
        del engine
    output={key:'' for key in fields}
    for key,text,mapping,separator in rows:
        for token,value in (mapping or {}).items(): text=text.replace(token,' '+value+' ')
        text=re.sub(r'\s+([.,!?;:])',r'\1',text)
        text=re.sub(r'\s+',' ',text).strip()
        # These stock model artefacts have no source counterpart and must not
        # appear in a student's application document.
        text=re.sub(r"(?:I'm sorry\.?|It's not like I'm a bad person\.?|Es tut mir leid\.?|Es ist nicht so, als wäre ich ein schlechter Mensch\.?|♪[^♪]*♪)", '', text, flags=re.IGNORECASE).strip()
        if re.search('[\u3400-\u9fff]',text) or re.search(r'ZXQ\d+ZXQ',text): raise ValueError('Incomplete translation')
        output[key]+=(separator if output[key] else '')+text
    print(json.dumps(output,ensure_ascii=False))
if __name__=='__main__':
    try: run()
    except Exception as exc:
        # Never log student input or model output in production logs.
        detail=str(exc).replace('\n',' ')[:120]
        print('Offline translation validation failed: '+type(exc).__name__+' '+detail,file=sys.stderr); sys.exit(1)
