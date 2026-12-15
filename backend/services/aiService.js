const { GoogleGenerativeAI } = require('@google/generative-ai');

// Check if Gemini API key is configured
const isGeminiEnabled = () => {
  return !!process.env.GEMINI_API_KEY;
};

const GEMINI_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];

const formatErrorDetails = (error) => {
  const cause = error?.cause;
  const causeMsg = cause ? ` (${cause.code || cause.message || cause})` : '';
  return `${error?.message || 'Unknown error'}${causeMsg}`;
};

// Lazily retrieve Gemini client so runtime/test env changes are respected
let cachedApiKey = null;
let genAI = null;
const getGeminiClient = () => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!genAI || cachedApiKey !== apiKey) {
    genAI = new GoogleGenerativeAI(apiKey);
    cachedApiKey = apiKey;
  }
  return genAI;
};

// @desc    Check if two question texts are too similar (basic deduplication)
// @param   newQuestion: String, previousList: Array of strings
function isTooSimilar(newQuestion, previousList) {
  if (!newQuestion || previousList.length === 0) return false;
  // Normalize: lowercase, strip punctuation and extra spaces
  const normalize = (str) => str.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
  const normalizedNew = normalize(newQuestion);

  for (const prev of previousList) {
    const normalizedPrev = normalize(prev);
    if (!normalizedPrev) continue;
    if (normalizedNew === normalizedPrev) {
      console.warn('[AI SERVICE] Exact duplicate detected. Retrying...');
      return true;
    }

    const newWords = new Set(normalizedNew.split(' ').filter(Boolean));
    const prevWords = normalizedPrev.split(' ').filter(Boolean);
    const sigNew = new Set([...newWords].filter(w => w.length > 3));
    const sigPrev = prevWords.filter(w => w.length > 3);

    let similarity = 0;
    if (sigNew.size > 0 && sigPrev.length > 0) {
      const commonSig = sigPrev.filter(w => sigNew.has(w));
      similarity = commonSig.length / Math.max(sigNew.size, new Set(sigPrev).size);
    } else {
      const commonAll = prevWords.filter(w => newWords.has(w));
      similarity = commonAll.length / Math.max(newWords.size, new Set(prevWords).size, 1);
    }

    if (similarity > 0.7) {
      console.warn(`[AI SERVICE] Duplicate detected (similarity: ${(similarity * 100).toFixed(0)}%). Retrying...`);
      return true;
    }
  }
  return false;
}

// @desc    Generate a single aptitude question using Gemini
exports.generateAIQuestion = async (level, previousQuestionsList = []) => {
  if (!isGeminiEnabled()) {
    console.warn('[AI SERVICE] Gemini API key not found. Using dynamic mock generator.');
    return generateDynamicMockQuestion(level, previousQuestionsList);
  }

  const MAX_RETRIES = 3;

  const schema = {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        questionText: { type: 'string', description: 'String containing the clear question statement' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of 4 options: [Option A, Option B, Option C, Option D]'
        },
        correctOptionIndex: { type: 'integer', description: '0-based index of the correct option (0, 1, 2, or 3)' },
        explanation: { type: 'string', description: 'Step-by-step mathematical solution explaining how the correct option was derived.' },
        topic: { type: 'string', description: 'The specific sub-topic or exam name (e.g., Percentages, TCS NQT, UPSC CSAT).' }
      },
      required: ['questionText', 'options', 'correctOptionIndex', 'explanation', 'topic']
    }
  };

  // Extract already-used topics so the AI avoids repeating them if possible
  const isObjectList = previousQuestionsList.length > 0 && typeof previousQuestionsList[0] === 'object';
  const questionTexts = isObjectList
    ? previousQuestionsList.map(q => q.questionText)
    : previousQuestionsList;

  let modelIndex = 0;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const modelName = GEMINI_MODELS[Math.min(modelIndex, GEMINI_MODELS.length - 1)];
    try {
      const client = getGeminiClient();
      const model = client.getGenerativeModel({ model: modelName });

      // Build a strongly-worded anti-duplication context
      let previousQuestionsContext;
      if (questionTexts.length === 0) {
        previousQuestionsContext = 'This is the FIRST question in the quiz session.';
      } else {
        previousQuestionsContext = [
          `ALREADY ASKED QUESTIONS (${questionTexts.length} total) — You MUST NOT repeat or rephrase ANY of these:`,
          ...questionTexts.map((q, idx) => `  ${idx + 1}. "${q}"`)
        ].join('\n');
      }

      const retryNote = attempt > 1
        ? `IMPORTANT: Your previous attempt was rejected for being too similar. Attempt #${attempt}: Pick a COMPLETELY DIFFERENT topic and scenario from ALL previous questions.`
        : '';

      const systemPrompt = `You are an expert Quantitative and Verbal Aptitude Test Engine specializing in competitive exams (e.g., TCS NQT, Infosys, UPSC CSAT, SSC CGL). Your role is to generate precise, error-free multiple-choice questions (MCQs).

### CORE RULES:
1. ACCURACY: Calculate every answer step-by-step internally before generating options. Exactly ONE option must be correct. The other 3 must be plausible distractors based on common calculation mistakes.
2. STRICT FORMAT: Return ONLY a valid JSON array matching the exact schema provided. Do not include introductory text, explanations outside JSON, or markdown code blocks (e.g., \`\`\`json).
3. EXPLANATION: Write clear, step-by-step mathematical derivations in the "explanation" field for post-test candidate review.

### OUTPUT JSON SCHEMA:
[
  {
    "questionText": "String containing the clear question statement",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "correctOptionIndex": 0,
    "explanation": "Step-by-step mathematical solution explaining how the correct option was derived.",
    "topic": "Topic or Exam name"
  }
]

### TARGET DIFFICULTY & TOPICS:
Difficulty Level: "${level}"

Topics / Exam Framework:
- Basic: Arithmetic, Percentages, Ratio, Profit & Loss, Average, Simple Interest, Time & Work, Number Series, Alphabet Series, Basic Reasoning
- Intermediate: Probability, Compound Interest, Data Interpretation, Coding-Decoding, Blood Relations, Clocks, Calendars, Syllogism, Seating Arrangement
- Advance: Advanced Aptitude, Critical Reasoning, Data Sufficiency, Puzzles, Statement & Assumption, Caselet DI, Number Theory
- Company Related: TCS NQT, Infosys, Wipro, Accenture, Cognizant, Capgemini, Deloitte, IBM, HCL placement test questions
- Government Exams: SSC CGL, UPSC CSAT, Banking PO, SBI Clerk, IBPS, RRB, TNPSC, Railway RRB questions

### STRICT UNIQUENESS RULES:
${previousQuestionsContext}

- Scenario, numbers, and topic MUST be distinct from ALL previous questions above.
${retryNote}`;

      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: systemPrompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 1.0
        }
      });

      const rawText = result.response.text();
      const cleanedText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
      let parsed = JSON.parse(cleanedText);

      if (Array.isArray(parsed)) {
        parsed = parsed[0];
      }

      if (!parsed || !parsed.questionText) {
        throw new Error('Invalid question object structure received from Gemini');
      }

      const letters = ['A', 'B', 'C', 'D'];
      const correctIdx = typeof parsed.correctOptionIndex === 'number' && parsed.correctOptionIndex >= 0 && parsed.correctOptionIndex <= 3
        ? parsed.correctOptionIndex
        : 0;

      if (!Array.isArray(parsed.options) || parsed.options.length !== 4) {
        throw new Error('Invalid options array received from Gemini');
      }

      const optionsList = parsed.options.map(o => String(o).trim());
      if (new Set(optionsList).size < 4) {
        throw new Error('Duplicate options received from Gemini');
      }

      const optionsObj = {
        A: optionsList[0],
        B: optionsList[1],
        C: optionsList[2],
        D: optionsList[3]
      };

      const question = {
        questionText: parsed.questionText,
        options: optionsObj,
        optionsList: optionsList,
        correctOptionIndex: correctIdx,
        correctOption: letters[correctIdx],
        explanation: parsed.explanation || '',
        topic: parsed.topic || level
      };

      // Post-generation deduplication check
      if (isTooSimilar(question.questionText, questionTexts)) {
        console.warn(`[AI SERVICE] Attempt ${attempt}/${MAX_RETRIES}: Question too similar, retrying...`);
        if (attempt === MAX_RETRIES) {
          console.warn('[AI SERVICE] All retries exhausted. Using dynamic mock generator.');
          return generateDynamicMockQuestion(level, previousQuestionsList);
        }
        continue;
      }

      console.log(`[AI SERVICE] Generated unique question on attempt ${attempt} (${modelName}): "${question.topic}"`);
      return question;

    } catch (error) {
      console.error(`[AI SERVICE] Gemini Question Generation Error (attempt ${attempt}, model ${modelName}):`, formatErrorDetails(error));
      modelIndex++;
      if (attempt === MAX_RETRIES) {
        console.warn('[AI SERVICE] Gemini API failed. Using dynamic mock generator.');
        return generateDynamicMockQuestion(level, previousQuestionsList);
      }
    }
  }

  return generateDynamicMockQuestion(level, previousQuestionsList);
};

// @desc    Generate a contextual hint for a quiz question using Gemini
// @param   questionText: String, options: Object {A,B,C,D}, hintNumber: 1|2|3
exports.generateHint = async (questionText, options, hintNumber = 1) => {
  if (!isGeminiEnabled()) {
    console.warn('[AI SERVICE] Gemini API key not found. Using mock hint.');
    return generateMockHint(questionText, options, hintNumber);
  }

  const client = getGeminiClient();
  for (const modelName of GEMINI_MODELS) {
    try {
      const model = client.getGenerativeModel({ model: modelName });

      const hintDirectiveness = {
        1: 'Level 1 Clue: Give a simple 1-sentence clue about the basic formula or idea to use.',
        2: 'Level 2 Clue: Give a simple 1-sentence tip on how to set up or solve the problem.',
        3: 'Level 3 Clue: Walk through the very first calculation step in 1-2 simple sentences.'
      };

      const promptText = `You are a friendly aptitude tutor. Give a very simple, easy-to-understand hint for this question.

Question: ${questionText}
Options:
A) ${options.A}
B) ${options.B}
C) ${options.C}
D) ${options.D}

Hint level: #${hintNumber} (${hintDirectiveness[hintNumber] || hintDirectiveness[1]})

STRICT SIMPLICITY GUIDELINES:
- Keep it ULTRA-CONCISE: Maximum 1 to 2 short, simple sentences (under 30 words total).
- Use simple, conversational language that anyone can easily understand.
- NO elaborate explanations, long derivations, or textbook jargon.
- Get straight to the point.
- NEVER state the correct answer or mention option letters (A, B, C, or D).`;

      const schema = {
        type: 'object',
        properties: {
          hint: {
            type: 'string',
            description: 'A very simple, short, 1-2 sentence hint.'
          }
        },
        required: ['hint']
      };

      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 0.3
        }
      });

      const responseText = result.response.text();
      return JSON.parse(responseText);

    } catch (error) {
      console.error(`[AI SERVICE] Gemini Hint Generation Error (${modelName}):`, formatErrorDetails(error));
    }
  }

  return generateMockHint(questionText, options, hintNumber);
};


// @desc    Perform overall user performance analysis
// @param   quizData: Object containing quiz stats, answers, and questions
exports.analyzePerformance = async (quizData) => {
  const { level, score, totalQuestions, questions, answers } = quizData;

  if (!isGeminiEnabled()) {
    console.warn('[AI SERVICE] Gemini API key not found. Using mock performance analysis.');
    return generateMockAnalysis(score, level);
  }

  const client = getGeminiClient();
  for (const modelName of GEMINI_MODELS) {
    try {
      const model = client.getGenerativeModel({ model: modelName });

      const schema = {
        type: 'object',
        properties: {
          strongTopics: {
            type: 'array',
            items: { type: 'string' },
            description: 'A list of 2-3 topics where the user performed well.'
          },
          weakTopics: {
            type: 'array',
            items: { type: 'string' },
            description: 'A list of 2-3 topics where the user made mistakes.'
          },
          learningSuggestions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific actionable learning tasks or resources to improve.'
          },
          difficultyAnalysis: {
            type: 'string',
            description: 'A brief evaluation of the user\'s performance at this level.'
          },
          recommendedNextLevel: {
            type: 'string',
            enum: ['Basic', 'Intermediate', 'Advance', 'Company Related', 'Government Exams'],
            description: 'The next recommended difficulty level.'
          }
        },
        required: ['strongTopics', 'weakTopics', 'learningSuggestions', 'difficultyAnalysis', 'recommendedNextLevel']
      };

      // Construct mapping of questions, topics and if user was correct
      const performanceSummary = questions.map((q, idx) => {
        const isCorrect = q.correctOption === answers[idx];
        return {
          topic: q.topic,
          question: q.questionText,
          userAnswer: answers[idx],
          correctAnswer: q.correctOption,
          status: isCorrect ? 'Correct' : 'Incorrect'
        };
      });

      const promptText = `Analyze the user's performance in a ${level} level aptitude quiz.
    
Here are the quiz details:
- Level: ${level}
- Score: ${score}/${totalQuestions}
- Performance breakdown:
${JSON.stringify(performanceSummary, null, 2)}

Please generate:
1. List of Strong Topics
2. List of Weak Topics / Areas of Improvement
3. Actionable learning suggestions to improve speed or accuracy
4. Overall feedback evaluating their performance (e.g. speed, concepts, common pitfalls)
5. Recommended next level (Must be one of: 'Basic', 'Intermediate', 'Advance', 'Company Related', 'Government Exams')`;

      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 0.5
        }
      });

      const responseText = result.response.text();
      return JSON.parse(responseText);

    } catch (error) {
      console.error(`[AI SERVICE] Gemini Analysis Error (${modelName}):`, formatErrorDetails(error));
    }
  }

  return generateMockAnalysis(score, level);
};

// --- Programmatic Mock Generators (No Stored Database Questions) ---

// Helper: ensure 4 strictly unique option strings (correctValue + 3 distinct distractors)
function buildDistinctOptions(correctValue, candidates, fallbackFn) {
  const unique = [String(correctValue)];
  const seen = new Set(unique);

  for (const cand of candidates) {
    const str = String(cand);
    if (!seen.has(str)) {
      seen.add(str);
      unique.push(str);
      if (unique.length === 4) break;
    }
  }

  let step = 1;
  while (unique.length < 4) {
    const extra = String(fallbackFn(step));
    if (!seen.has(extra)) {
      seen.add(extra);
      unique.push(extra);
    }
    step++;
  }

  return unique;
}

// Helper: shift uppercase word letters by shiftAmount
function shiftWord(word, shiftAmount) {
  return word
    .split('')
    .map((ch) => {
      const code = ch.charCodeAt(0) - 65;
      const shifted = ((code + shiftAmount) % 26 + 26) % 26;
      return String.fromCharCode(65 + shifted);
    })
    .join('');
}

// @desc    Dynamically generate a question programmatically
function generateDynamicMockQuestion(level, previousQuestionsList = []) {
  const topics = {
    Basic: ['Percentages', 'Profit & Loss', 'Average', 'Ratio', 'Simple Interest'],
    Intermediate: ['Probability', 'Clocks', 'Compound Interest', 'Coding-Decoding'],
    Advance: ['Number Theory', 'Advanced Aptitude'],
    'Company Related': ['TCS Questions', 'Infosys Questions', 'Accenture Questions'],
    'Government Exams': ['UPSC CSAT Questions', 'SSC CGL Questions']
  };

  const levelTopics = topics[level] || topics.Basic;

  // Accept both string list and object list for previousQuestionsList
  const isObjectList = previousQuestionsList.length > 0 && typeof previousQuestionsList[0] === 'object';
  const askedQuestions = isObjectList
    ? previousQuestionsList.map(q => q.questionText)
    : previousQuestionsList;
  const askedSet = new Set(askedQuestions.map(q => String(q).trim().toLowerCase()));
  const askedTopics = isObjectList
    ? previousQuestionsList.map(q => q.topic || '')
    : [];

  let topic = levelTopics.find(t => !askedTopics.includes(t));
  if (!topic) {
    topic = levelTopics[Math.floor(Math.random() * levelTopics.length)];
  }

  const buildSingleQuestion = (selectedTopic) => {
    let questionText = '';
    let correctAnswer = '';
    let optionValues = [];
    let explanation = '';

    if (selectedTopic === 'Percentages') {
      const total = (Math.floor(Math.random() * 9) + 4) * 10; // 40 to 120
      const percentChoices = [20, 30, 40, 60, 70, 80];
      const percent = percentChoices[Math.floor(Math.random() * percentChoices.length)];
      const boys = Math.round(total * (1 - percent / 100));
      const girls = total - boys;
      questionText = `In a class of ${total} students, ${percent}% are girls. How many boys are in the class?`;
      correctAnswer = `${boys}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${girls}`, `${boys + 10}`, `${Math.max(1, boys - 5)}`, `${boys + 5}`],
        (s) => `${boys + s * 3}`
      );
      explanation = `If ${percent}% are girls, then boys represent ${100 - percent}% of the class. Therefore, number of boys = ${100 - percent}% of ${total} = (${100 - percent}/100) * ${total} = ${boys}.`;
    }
    else if (selectedTopic === 'Profit & Loss') {
      const cp = (Math.floor(Math.random() * 15) + 5) * 10; // 50 to 190
      const profitPercent = (Math.floor(Math.random() * 6) + 2) * 5; // 10 to 35
      const sp = Math.round(cp * (100 + profitPercent)) / 100;
      const profit = Math.round((sp - cp) * 100) / 100;
      questionText = `A shopkeeper buys an item for $${cp} and sells it for $${sp}. What is the profit percentage?`;
      correctAnswer = `${profitPercent}%`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${profitPercent + 5}%`, `${Math.max(1, profitPercent - 5)}%`, `${profitPercent + 10}%`, `${profitPercent + 15}%`],
        (s) => `${profitPercent + s * 4}%`
      );
      explanation = `Profit = Selling Price - Cost Price = $${sp} - $${cp} = $${profit}. Profit % = (Profit / Cost Price) * 100 = (${profit} / ${cp}) * 100 = ${profitPercent}%.`;
    }
    else if (selectedTopic === 'Average') {
      const num1 = Math.floor(Math.random() * 30) + 10;
      const num2 = Math.floor(Math.random() * 30) + 20;
      const num3 = Math.floor(Math.random() * 30) + 30;
      const sum = num1 + num2 + num3;
      const avg = Math.round((sum / 3) * 10) / 10;
      questionText = `Find the average of the three numbers: ${num1}, ${num2}, and ${num3}.`;
      correctAnswer = `${avg}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [
          `${Math.round((avg + 2) * 10) / 10}`,
          `${Math.round((avg - 1.5) * 10) / 10}`,
          `${Math.round((avg + 4) * 10) / 10}`,
          `${Math.round((avg - 3) * 10) / 10}`
        ],
        (s) => `${Math.round((avg + s * 2.5) * 10) / 10}`
      );
      explanation = `Average = (Sum of all values) / Total number of values = (${num1} + ${num2} + ${num3}) / 3 = ${sum} / 3 = ${avg}.`;
    }
    else if (selectedTopic === 'Ratio') {
      const ratioVal = Math.floor(Math.random() * 4) + 2; // 2 to 5
      const totalParts = ratioVal + (ratioVal + 1);
      const multiplier = (Math.floor(Math.random() * 6) + 4) * 2; // 8 to 18
      const sum = totalParts * multiplier;
      const smaller = ratioVal * multiplier;
      questionText = `If the ratio of two numbers is ${ratioVal}:${ratioVal + 1} and their sum is ${sum}, find the smaller number.`;
      correctAnswer = `${smaller}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${smaller + multiplier}`, `${Math.max(1, smaller - multiplier)}`, `${sum / 2}`, `${smaller + 6}`],
        (s) => `${smaller + s * 5}`
      );
      explanation = `Let the numbers be ${ratioVal}x and ${ratioVal + 1}x. Their sum = ${totalParts}x = ${sum} => x = ${multiplier}. The smaller number is ${ratioVal}x = ${ratioVal} * ${multiplier} = ${smaller}.`;
    }
    else if (selectedTopic === 'Simple Interest') {
      const principal = (Math.floor(Math.random() * 9) + 1) * 500; // 500 to 4500
      const rate = Math.floor(Math.random() * 6) + 4; // 4 to 9%
      const years = Math.floor(Math.random() * 4) + 2; // 2 to 5 years
      const si = Math.round((principal * rate * years) / 100);
      questionText = `Find the simple interest on $${principal} at ${rate}% per annum for ${years} years.`;
      correctAnswer = `$${si}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`$${si + 50}`, `$${Math.max(10, si - 50)}`, `$${si + 100}`, `$${Math.round(si * 1.2)}`],
        (s) => `$${si + s * 75}`
      );
      explanation = `Simple Interest (SI) = (P * R * T) / 100 = (${principal} * ${rate} * ${years}) / 100 = $${si}.`;
    }
    else if (selectedTopic === 'Probability') {
      const targetSum = Math.floor(Math.random() * 7) + 5; // 5 to 11
      let outcomes = 0;
      for (let d1 = 1; d1 <= 6; d1++) {
        for (let d2 = 1; d2 <= 6; d2++) {
          if (d1 + d2 === targetSum) outcomes++;
        }
      }
      questionText = `What is the probability of getting a sum of ${targetSum} when throwing two fair six-sided dice?`;
      correctAnswer = `${outcomes}/36`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${outcomes + 1}/36`, `${Math.max(1, outcomes - 1)}/36`, `${outcomes + 2}/36`, `${outcomes + 3}/36`],
        (s) => `${outcomes + s + 2}/36`
      );
      explanation = `Total possible outcomes with 2 dice = 36. Favorable outcomes for a sum of ${targetSum} is ${outcomes}. Hence, probability = ${outcomes}/36.`;
    }
    else if (selectedTopic === 'Clocks') {
      const hours = Math.floor(Math.random() * 5) + 2; // 2 to 6
      const minutes = (Math.floor(Math.random() * 6) + 1) * 5; // 5 to 30
      const angle = Math.abs(30 * hours - 5.5 * minutes);
      questionText = `At what angle are the hands of a clock inclined at ${hours} hours ${minutes} minutes?`;
      correctAnswer = `${angle} degrees`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${angle + 10} degrees`, `${angle + 15} degrees`, `${Math.abs(angle - 5)} degrees`, `${angle + 25} degrees`],
        (s) => `${angle + s * 12} degrees`
      );
      explanation = `Using the formula: Angle = |30 * H - 5.5 * M| = |30 * ${hours} - 5.5 * ${minutes}| = |${30 * hours} - ${5.5 * minutes}| = ${angle} degrees.`;
    }
    else if (selectedTopic === 'Compound Interest') {
      const principal = (Math.floor(Math.random() * 5) + 1) * 1000; // 1000 to 5000
      const rateChoices = [10, 20];
      const rate = rateChoices[Math.floor(Math.random() * rateChoices.length)];
      const factor = rate === 10 ? 1.21 : 1.44;
      const amount = Math.round(principal * factor);
      const ci = amount - principal;
      questionText = `Find the compound interest on $${principal} at ${rate}% per annum for 2 years compounded annually.`;
      correctAnswer = `$${ci}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`$${ci + 20}`, `$${ci - 20}`, `$${Math.round(principal * (rate / 100) * 2)}`, `$${ci + 50}`],
        (s) => `$${ci + s * 35}`
      );
      explanation = `Amount = P * (1 + R/100)^2 = ${principal} * (${1 + rate / 100})^2 = $${amount}. Compound Interest = Amount - Principal = $${ci}.`;
    }
    else if (selectedTopic === 'Coding-Decoding') {
      const pairs = [
        ['APEX', 'QUIZ'], ['MIND', 'TEST'], ['CODE', 'BYTE'], ['DATA', 'GRID'],
        ['MATH', 'FAST'], ['STAR', 'MOON'], ['GAME', 'PLAY'], ['WORK', 'TIME'],
        ['TEAM', 'GOAL'], ['BOOK', 'PAGE'], ['PLAN', 'STEP'], ['LAMP', 'DESK']
      ];
      const [sampleWord, targetWord] = pairs[Math.floor(Math.random() * pairs.length)];
      const shift = [1, 2, 3][Math.floor(Math.random() * 3)];
      const encodedSample = shiftWord(sampleWord, shift);
      const encodedTarget = shiftWord(targetWord, shift);
      questionText = `In a certain code, "${sampleWord}" is written as "${encodedSample}". How is "${targetWord}" written in that code?`;
      correctAnswer = encodedTarget;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [shiftWord(targetWord, shift + 1), shiftWord(targetWord, -shift), shiftWord(encodedTarget, 1), shiftWord(targetWord, shift + 2)],
        (s) => shiftWord(encodedTarget, s + 1)
      );
      explanation = `Each letter is shifted forward by +${shift} in the alphabet. Applying a +${shift} shift to "${targetWord}" produces "${encodedTarget}".`;
    }
    else if (selectedTopic === 'Number Theory') {
      const primes = [7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97, 101];
      const bases = [2, 3, 5];
      const divisor = primes[Math.floor(Math.random() * primes.length)];
      const base = bases[Math.floor(Math.random() * bases.length)];
      const power = divisor - 1;
      questionText = `Find the remainder when ${base}^${power} is divided by the prime number ${divisor}.`;
      correctAnswer = '1';
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${divisor - 1}`, `${base}`, `${Math.floor(divisor / 2)}`, '0'],
        (s) => `${s + 3}`
      );
      explanation = `By Fermat's Little Theorem, if p is a prime and a is not divisible by p, then a^(p-1) ≡ 1 (mod p). Here, ${divisor} is prime and not a divisor of ${base}, so ${base}^${power} ≡ 1 (mod ${divisor}).`;
    }
    else if (selectedTopic === 'Advanced Aptitude') {
      const diff = Math.floor(Math.random() * 5) + 1; // 1 to 5
      const resultVal = diff * diff;
      const diffText = diff === 1 ? 'consecutive integers (differ by 1)' : `integers that differ by ${diff}`;
      questionText = `If the equation x^2 - px + q = 0 has roots that are ${diffText}, what is the value of p^2 - 4q?`;
      correctAnswer = `${resultVal}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${resultVal + 1}`, `${resultVal + 3}`, '0', `${diff * 2}`],
        (s) => `${resultVal + s + 4}`
      );
      explanation = `Let the roots be r and r+${diff}. Sum p = 2r+${diff}, product q = r(r+${diff}). Then p^2 - 4q = (2r+${diff})^2 - 4r(r+${diff}) = ${diff}^2 = ${resultVal}.`;
    }
    else if (selectedTopic === 'TCS Questions') {
      const presets = [
        [8, 6, 12, 4], [10, 6, 12, 5], [12, 5, 10, 6], [9, 8, 12, 6],
        [15, 4, 10, 6], [14, 6, 12, 7], [16, 5, 10, 8], [18, 4, 9, 8],
        [12, 10, 15, 8], [20, 6, 15, 8], [10, 9, 15, 6], [12, 7, 14, 6]
      ];
      const [men, days, targetDays, requiredMen] = presets[Math.floor(Math.random() * presets.length)];
      questionText = `In a placement test: If ${men} men can complete a project in ${days} days, how many men are needed to complete it in ${targetDays} days?`;
      correctAnswer = `${requiredMen}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${requiredMen + 2}`, `${Math.max(1, requiredMen - 1)}`, `${men}`, `${requiredMen + 4}`],
        (s) => `${requiredMen + s + 3}`
      );
      explanation = `Formula: M1 * D1 = M2 * D2. Therefore, ${men} * ${days} = M2 * ${targetDays} => M2 = (${men * days}) / ${targetDays} = ${requiredMen}.`;
    }
    else if (selectedTopic === 'Infosys Questions') {
      const startOffset = Math.floor(Math.random() * 14); // 0 to 13 so 5 pairs fit within A-Z
      const makePair = (idx) => String.fromCharCode(65 + idx) + String.fromCharCode(65 + idx + 1);
      const seq = [0, 2, 4, 6].map((d) => makePair(startOffset + d));
      const answerPair = makePair(startOffset + 8);
      questionText = `Solve the next sequence element: ${seq.join(', ')}, ...`;
      correctAnswer = answerPair;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [makePair(startOffset + 10), makePair(startOffset + 7), makePair(startOffset + 9), answerPair.split('').reverse().join('')],
        (s) => makePair((startOffset + 10 + s) % 24)
      );
      explanation = `The sequence follows successive two-letter alphabetical pairs. Hence, ${answerPair} follows ${seq[3]}.`;
    }
    else if (selectedTopic === 'Accenture Questions') {
      const ageRatio = Math.floor(Math.random() * 3) + 2; // 2, 3, or 4
      const younger = Math.floor(Math.random() * 10) + 8; // 8 to 17
      const older = younger * ageRatio;
      const sum = younger + older;
      questionText = `The age ratio of father and son is ${ageRatio}:1. If the sum of their ages is ${sum}, find the father's age.`;
      correctAnswer = `${older} years`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${younger} years`, `${older + 5} years`, `${Math.max(1, older - 5)} years`, `${older + 10} years`],
        (s) => `${older + s * 3} years`
      );
      explanation = `Let ages be ${ageRatio}x and x. ${ageRatio}x + x = ${sum} => ${ageRatio + 1}x = ${sum} => x = ${younger}. Father is ${ageRatio}x = ${older} years old.`;
    }
    else if (selectedTopic === 'UPSC CSAT Questions') {
      const combos = [
        [20, 40, 50], [30, 60, 50], [40, 80, 50], [25, 50, 50],
        [45, 75, 60], [24, 60, 40], [30, 50, 60], [40, 50, 80],
        [15, 60, 25], [36, 45, 80], [20, 80, 25], [40, 60, 67]
      ];
      const [valA, valB, pct] = combos[Math.floor(Math.random() * combos.length)];
      questionText = `If ${valA}% of A is equal to ${valB}% of B, approximately what percentage of A is B?`;
      correctAnswer = `${pct}%`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`${pct + 15}%`, `${Math.max(10, pct - 15)}%`, `${pct + 25}%`, '120%'],
        (s) => `${pct + s * 10}%`
      );
      explanation = `${valA / 100}A = ${valB / 100}B => B = (${valA}/${valB})A. Converting to percentage gives approximately ${pct}% of A.`;
    }
    else {
      // Default SSC CGL Questions
      const combos = [
        [10, 10, 100], [10, 15, 125], [15, 10, 150], [20, 10, 180],
        [12, 13, 200], [10, 20, 240], [15, 15, 300], [20, 20, 400]
      ];
      const [loss, gain, diffVal] = combos[Math.floor(Math.random() * combos.length)];
      const cp = Math.round((diffVal * 100) / (loss + gain));
      questionText = `A shopkeeper sells an article at a loss of ${loss}%. If he had sold it for $${diffVal} more, he would have gained ${gain}%. Find the Cost Price.`;
      correctAnswer = `$${cp}`;
      optionValues = buildDistinctOptions(
        correctAnswer,
        [`$${cp + 100}`, `$${Math.max(50, cp - 100)}`, `$${Math.round(cp * 1.2)}`, `$${cp + 150}`],
        (s) => `$${cp + s * 80}`
      );
      explanation = `The difference in percentage = ${loss}% + ${gain}% = ${loss + gain}%. So ${loss + gain}% of Cost Price = $${diffVal} => Cost Price = $${cp}.`;
    }

    return { questionText, correctAnswer, optionValues, explanation };
  };

  // Try multiple times to avoid repeating any previously asked question
  let chosen = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    const candidateTopic = attempt < 5
      ? topic
      : levelTopics[Math.floor(Math.random() * levelTopics.length)];
    const generated = buildSingleQuestion(candidateTopic);
    if (!askedSet.has(generated.questionText.trim().toLowerCase())) {
      topic = candidateTopic;
      chosen = generated;
      break;
    }
    chosen = generated;
  }

  let { questionText, correctAnswer, optionValues, explanation } = chosen;
  if (askedSet.has(questionText.trim().toLowerCase())) {
    questionText = `${questionText} [Variant #${askedQuestions.length + 1}]`;
  }

  // Randomize option placement (shuffle)
  const letters = ['A', 'B', 'C', 'D'];
  const shuffledValues = [...optionValues];
  for (let i = shuffledValues.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffledValues[i], shuffledValues[j]] = [shuffledValues[j], shuffledValues[i]];
  }

  const randomizedOptions = {
    A: shuffledValues[0],
    B: shuffledValues[1],
    C: shuffledValues[2],
    D: shuffledValues[3]
  };

  const correctIndex = shuffledValues.indexOf(correctAnswer);
  const correctLetter = letters[correctIndex >= 0 ? correctIndex : 0];

  return {
    questionText,
    options: randomizedOptions,
    optionsList: shuffledValues,
    correctOptionIndex: correctIndex >= 0 ? correctIndex : 0,
    correctOption: correctLetter,
    explanation,
    topic
  };
}

// @desc    Dynamically generate hints programmatically
function generateMockHint(questionText, options, hintNumber) {
  const fallbackHints = [
    'Concept Clue: Check the core relationship between the key quantities given.',
    'Method Clue: Eliminate options that are clearly too high or too low.',
    'Step-by-Step Clue: Start by setting up the first basic equation or calculation step.'
  ];
  return { hint: fallbackHints[hintNumber - 1] || fallbackHints[0] };
}

// @desc    Dynamically generate analysis programmatically
function generateMockAnalysis(score, level) {
  const strongTopics = score >= 7 ? ["Aptitude Speed", "Conceptual Accuracy"] : ["Basic Logic Operations"];
  const weakTopics = score >= 7 ? ["Complex calculations"] : ["Core Arithmetic", "Time Management"];
  const learningSuggestions = score >= 7 
    ? ["Practice short-cut calculation methods", "Solve advanced logic puzzles"]
    : ["Revisit basic percentage and average rules", "Take timed mock quizzes to improve speed"];
  
  const difficultyAnalysis = score >= 7 
    ? "Excellent execution! You have strong core fundamentals and high accuracy."
    : "Decent effort, but you need to strengthen conceptual clarity and work on speed.";

  let recommendedNextLevel = level;
  if (score >= 8) {
    if (level === 'Basic') recommendedNextLevel = 'Intermediate';
    else if (level === 'Intermediate') recommendedNextLevel = 'Advance';
  } else if (score < 5) {
    if (level === 'Advance') recommendedNextLevel = 'Intermediate';
    else if (level === 'Intermediate') recommendedNextLevel = 'Basic';
  }

  return {
    strongTopics,
    weakTopics,
    learningSuggestions,
    difficultyAnalysis,
    recommendedNextLevel
  };
}


