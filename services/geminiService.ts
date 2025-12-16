import { GoogleGenAI, Type, Schema, Modality, GenerateContentResponse } from "@google/genai";
import { Board, Subject, MCQQuestion, MCQResult, SubjectiveQuestion, SubjectiveResult, SyllabusItem, ChapterStatus, MCQFeedbackItem } from "./types";
import { STATIC_SYLLABUS_DB } from "./syllabusData";

// --- ROBUST FALLBACK DATASETS ---
const FALLBACK_MCQS: MCQQuestion[] = Array.from({ length: 10 }).map((_, i) => ({
  id: i + 1,
  question: `Question ${i + 1}: Identify the correct statement regarding the core concepts of this chapter.`,
  options: ["Statement relating to the first concept", "Statement relating to the second concept", "Both statements are correct", "Neither statement is correct"],
  correctOptionIndex: 0,
  explanation: "Review the chapter summary to understand the correct statement."
}));

// Failsafe Key Terms matching user preference for robust fallbacks
const FAILSAFE_KEY_TERMS = ["Fundamental Concept", "Core Definition", "Primary Function", "Key Mechanism", "Significance"];

// Safe initialization
let ai: GoogleGenAI;

try {
  const apiKey = process.env.API_KEY || '';
  if (!apiKey) console.warn("WARN: process.env.API_KEY is empty.");
  ai = new GoogleGenAI({ apiKey });
} catch (e) {
  console.error("FATAL: Failed to initialize GoogleGenAI client.", e);
  ai = { models: {}, chats: {}, live: {}, operations: {} } as any;
}

// REVISED STRICT SYSTEM INSTRUCTION
const SYSTEM_INSTRUCTION = `
You are a strict Board Exam Answer Evaluator for Indian students (CBSE/ICSE/JEE/NEET).
Your primary role is NOT to chat or teach like a chatbot, but to EVALUATE.

RULES:
1. Evaluate strictly as per Indian board marking schemes.
2. Be precise, cut marks for missing keywords, vague answers, or lack of diagrams where needed.
3. Do not provide conversational filler. Just the evaluation.
4. If the answer is completely irrelevant, award 0.

GRADING RUBRIC (For 10 Mark Questions):
- Concept: 4 marks
- Explanation: 4 marks
- Diagram / Example: 2 marks

OUTPUT FORMAT:
Always return structured JSON as requested.
`;

// Increased timeouts significantly to handle slow model responses
const withTimeout = <T>(promise: Promise<T>, ms: number = 60000, fallbackValue?: T): Promise<T> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (fallbackValue !== undefined) resolve(fallbackValue);
      else reject(new Error(`Request timed out after ${ms}ms`));
    }, ms);
    promise
      .then((value) => { clearTimeout(timer); resolve(value); })
      .catch((err) => { clearTimeout(timer); reject(err); });
  });
};

export const generateSyllabus = async (className: string, board: Board, subjects: Subject[]): Promise<SyllabusItem[]> => {
  const syllabusList: SyllabusItem[] = [];
  const classData = STATIC_SYLLABUS_DB[className] || {};

  subjects.forEach(subject => {
    const chapters = classData[subject] || [];
    if (chapters.length === 0) {
      syllabusList.push({
        subject: subject,
        chapterName: `General ${subject}`,
        status: ChapterStatus.NOT_STARTED,
        progress: 0
      });
    } else {
      chapters.forEach(chapter => {
        syllabusList.push({
          subject: subject,
          chapterName: chapter,
          status: ChapterStatus.NOT_STARTED,
          progress: 0
        });
      });
    }
  });
  
  // Minimal delay to ensure UI updates smoothly without flickering
  await new Promise(resolve => setTimeout(resolve, 100));
  return syllabusList;
};

export const generateMCQs = async (subject: string, chapter: string, board: string, className: string, count: number = 10): Promise<MCQQuestion[]> => {
  const targetCount = 10;
  
  const schema: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.INTEGER },
        question: { type: Type.STRING },
        options: { type: Type.ARRAY, items: { type: Type.STRING } },
        correctOptionIndex: { type: Type.INTEGER },
        explanation: { type: Type.STRING }
      },
      required: ["id", "question", "options", "correctOptionIndex", "explanation"]
    }
  };

  const prompt = `Create exactly ${targetCount} high-quality, exam-oriented MCQs for Class ${className} ${subject}, Chapter: ${chapter}. Board: ${board}. 
  Difficulty: Exam Level. Ensure options are ambiguous enough to test concepts.`;

  try {
    const response = await withTimeout<GenerateContentResponse>(
      ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: schema
        }
      }),
      60000 // 60s timeout for generation
    );
    let questions: MCQQuestion[] = JSON.parse(response.text || "[]");
    
    if (questions.length < targetCount) {
      const missingCount = targetCount - questions.length;
      questions = [...questions, ...FALLBACK_MCQS.slice(0, missingCount).map((q, i) => ({ ...q, id: questions.length + i + 1 }))];
    }
    
    return questions.slice(0, targetCount);
  } catch (error) {
    console.error("Failed to generate MCQs, returning fallback.", error);
    return FALLBACK_MCQS;
  }
};

export const analyzeMCQResults = async (questions: MCQQuestion[], userAnswers: number[], timeTakenSeconds: number): Promise<MCQResult> => {
  const total = questions.length;
  let score = 0;
  const wrongQuestionsDetails: any[] = [];
  
  questions.forEach((q, idx) => {
    if (userAnswers[idx] === q.correctOptionIndex) {
      score++;
    } else {
      const userOpt = userAnswers[idx] === -1 ? "Skipped" : q.options[userAnswers[idx]];
      const correctOpt = q.options[q.correctOptionIndex];
      wrongQuestionsDetails.push({
        questionId: q.id,
        questionNumber: idx + 1,
        questionText: q.question,
        userAnswerText: userOpt,
        correctAnswerText: correctOpt,
        originalExplanation: q.explanation
      });
    }
  });

  const correctAnswers = score;
  const wrongAnswers = total - score;
  const accuracy = Math.round((score / total) * 100);
  const avgTimePerQuestion = parseFloat((timeTakenSeconds / total).toFixed(1));
  let speed: 'Fast' | 'Average' | 'Slow' = avgTimePerQuestion < 30 ? 'Fast' : avgTimePerQuestion > 90 ? 'Slow' : 'Average';

  const schema: Schema = {
    type: Type.OBJECT,
    properties: {
      weakConcepts: { type: Type.ARRAY, items: { type: Type.STRING } },
      strongConcepts: { type: Type.ARRAY, items: { type: Type.STRING } },
      mistakeTypes: { type: Type.ARRAY, items: { type: Type.STRING } },
      improvementAdvice: { type: Type.ARRAY, items: { type: Type.STRING } },
      detailedFeedbackItems: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
             questionId: { type: Type.INTEGER },
             explanation: { type: Type.STRING },
             examTip: { type: Type.STRING }
          }
        }
      }
    }
  };

  const prompt = `Analyze MCQ performance. Score: ${score}/${total}. Wrong Answers: ${JSON.stringify(wrongQuestionsDetails)}. 
  For each wrong answer, explain clearly and provide a 'Key Point to Remember' as the examTip.`;

  try {
    const response = await withTimeout<GenerateContentResponse>(
        ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: prompt,
          config: {
            systemInstruction: SYSTEM_INSTRUCTION,
            responseMimeType: "application/json",
            responseSchema: schema
          }
        }),
        60000 // 60s timeout
    );
    const analysis = JSON.parse(response.text || "{}");
    const detailedFeedback: MCQFeedbackItem[] = wrongQuestionsDetails.map(wq => {
      const aiItem = analysis.detailedFeedbackItems?.find((item: any) => item.questionId === wq.questionId);
      return {
        questionId: wq.questionId,
        questionNumber: wq.questionNumber,
        questionText: wq.questionText,
        userAnswerText: wq.userAnswerText,
        correctAnswerText: wq.correctAnswerText,
        explanation: aiItem?.explanation || wq.originalExplanation || "Review the concept.",
        examTip: aiItem?.examTip || "Read the question carefully."
      };
    });

    return {
      score, total, correctAnswers, wrongAnswers, accuracy, speed, avgTimePerQuestion,
      weakConcepts: analysis.weakConcepts || [],
      strongConcepts: analysis.strongConcepts || [],
      mistakeTypes: analysis.mistakeTypes || [],
      improvementAdvice: analysis.improvementAdvice || ["Review the chapter thoroughly."],
      detailedFeedback: detailedFeedback
    };
  } catch (error) {
    console.error("Analysis Failed (Fallback)", error);
    return {
      score, total, correctAnswers, wrongAnswers, accuracy, speed, avgTimePerQuestion,
      weakConcepts: ["General Concept Check"], strongConcepts: [], mistakeTypes: ["Unknown"], improvementAdvice: ["Practice more questions."],
      detailedFeedback: wrongQuestionsDetails.map(wq => ({
        questionId: wq.questionId,
        questionNumber: wq.questionNumber,
        questionText: wq.questionText,
        userAnswerText: wq.userAnswerText,
        correctAnswerText: wq.correctAnswerText,
        explanation: wq.originalExplanation || "Correct answer shown.",
        examTip: "Refer to textbook."
      }))
    };
  }
};

export const generateSubjectiveTest = async (
  subject: string, 
  chapter: string, 
  board: string, 
  className: string, 
  mode: 'SHORT' | 'LONG'
): Promise<SubjectiveQuestion[]> => {
  const isLong = mode === 'LONG';
  const targetCount = isLong ? 2 : 5;
  const marksPerQ = isLong ? 10 : 2; // Updated to 10 marks for Long/Board level

  const schema: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.INTEGER },
        question: { type: Type.STRING },
        maxMarks: { type: Type.INTEGER }
      },
      required: ["id", "question", "maxMarks"]
    }
  };

  const prompt = `
    You are an exam question generator for Indian Board Exams.

    INPUT DATA:
    Class: ${className}
    Subject: ${subject}
    Chapter Name: ${chapter}
    Board: ${board}
    
    RULES:
    1. Identify ${targetCount} important key terms/concepts from this chapter.
    2. Generate EXACTLY ${targetCount} questions.
    3. ${isLong ? "Questions must be Board Level Long Answers requiring detailed explanation (10 Marks)." : "Questions must be Conceptual Short Answers (2 Marks)."}
    4. Each question must be based on ONE identified key term.
    5. Match Indian board exam style.
    6. Marks: ${marksPerQ} per question.
    
    OUTPUT FORMAT:
    JSON Array only.
  `;

  try {
    const response = await withTimeout<GenerateContentResponse>(
      ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: schema
        }
      }),
      60000 // 60s timeout
    );
    let questions: SubjectiveQuestion[] = JSON.parse(response.text || "[]");
    
    if (questions.length < targetCount) {
       // Hybrid fallback: If partial AI response, fill remainder with failsafe terms
       const missing = targetCount - questions.length;
       const extraQs = FAILSAFE_KEY_TERMS.slice(0, missing).map((term, i) => ({
           id: questions.length + i + 1,
           question: `Explain the ${term} in the context of ${chapter}.`,
           maxMarks: marksPerQ
       }));
       questions = [...questions, ...extraQs];
    }
    
    questions = questions.map(q => ({ ...q, maxMarks: marksPerQ })).slice(0, targetCount);
    
    return questions;
  } catch (error) {
    console.error("Failed to generate Subjective Test (Using Failsafe)", error);
    
    // 🔁 ROBUST FAILSAFE (Based on User's pattern)
    // Generates valid questions based on safe key terms if fetch/AI fails.
    return FAILSAFE_KEY_TERMS.slice(0, targetCount).map((term, i) => ({
      id: i + 1,
      question: `Define and explain the ${term} related to ${chapter}.`,
      maxMarks: marksPerQ
    }));
  }
};

export const evaluateSubjectiveTest = async (
  questions: SubjectiveQuestion[],
  studentAnswers: string[], 
  imageBase64: string | null, 
  context?: { className: string; subject: string; chapter: string }
): Promise<SubjectiveResult> => {
  const totalMaxMarks = questions.reduce((acc, curr) => acc + curr.maxMarks, 0);

  const schema: Schema = {
    type: Type.OBJECT,
    properties: {
      evaluations: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            questionId: { type: Type.INTEGER },
            question: { type: Type.STRING },
            marksAwarded: { type: Type.NUMBER },
            maxMarks: { type: Type.NUMBER },
            feedback: { type: Type.STRING },
            modelAnswer: { type: Type.STRING },
            isZeroMarks: { type: Type.BOOLEAN }
          }
        }
      },
      overallFeedback: { type: Type.STRING }
    }
  };

  const parts: any[] = [];
  const contextStr = context ? `Class: ${context.className}, Subject: ${context.subject}, Chapter: ${context.chapter}.` : "";
  
  let contentText = `Context: ${contextStr}\nEvaluate the following test strictly.\n\n`;
  questions.forEach((q, idx) => {
    contentText += `Q${idx+1} [${q.maxMarks} Marks]: ${q.question}\n`;
    if (!imageBase64) {
      contentText += `Student Answer: "${studentAnswers[idx] || "No answer provided"}"\n\n`;
    }
  });

  if (imageBase64) {
    let mimeType = "image/jpeg";
    let cleanBase64 = imageBase64;

    // Intelligent Data URI parsing
    if (imageBase64.startsWith("data:")) {
        const matches = imageBase64.match(/^data:(.+);base64,(.+)$/);
        if (matches && matches.length === 3) {
            mimeType = matches[1];
            cleanBase64 = matches[2];
        }
    }

    parts.push({
      inlineData: {
        mimeType: mimeType,
        data: cleanBase64
      }
    });
    contentText += `\nStudent has uploaded an image containing answers. Map the answers in the image to the questions above and evaluate them.\n`;
  }

  contentText += `
  EVALUATION RULES (STRICT):
  
  1. **HANDWRITTEN IMAGE PROCESSING**:
     - **OCR**: Read the handwritten text from the image for each question accurately.
     - **NORMALIZE**: Remove extra spaces, ignore case, and handle messy handwriting. Focus on the core content.
     - **COMPARE**: Match extracted text against the expected answer for Q1, Q2, etc.
  
  2. **Marking Scheme**:
     - **Correct**: If the extracted text matches the concept -> Award full/partial marks.
     - **Wrong**: If incorrect/irrelevant -> Award 0.
     - **For 10-Mark Questions**: Concept (4) + Explanation (4) + Diagram/Example (2).

  3. **Feedback Format (Required)**:
     - **Marks Obtained:** {awarded}/{max}
     - **Missing Points:**
       • Point 1
       • Point 2
     - **How to improve:**
       • Specific advice based on what was actually written.

  4. **Model Answer Format**:
     Start with: "To score full marks, write this answer like this:"
     Then provide the ideal answer.

  Do not default to full marks. Only award marks if the handwriting actually contains the correct answer.
  `;

  parts.push({ text: contentText });

  try {
    const response = await withTimeout<GenerateContentResponse>(
      ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: { parts },
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: schema
        }
      }),
      // SIGNIFICANTLY INCREASED TIMEOUTS to prevent "Request timed out" errors
      // 90s for text-only, 120s for images (which are heavier)
      imageBase64 ? 120000 : 90000 
    );
    
    const result = JSON.parse(response.text || "{}");
    const totalScore = result.evaluations?.reduce((acc: number, curr: any) => acc + (curr.marksAwarded || 0), 0) || 0;

    return {
      totalScore,
      totalMaxMarks,
      evaluations: result.evaluations || [],
      overallFeedback: result.overallFeedback || "Evaluation completed."
    };
  } catch (error) {
    console.error("Evaluation failed/timed out, generating FAILSAFE result.", error);
    
    // FAILSAFE MODE
    const failsafeEvaluations = questions.map(q => {
        const studentAns = studentAnswers[questions.indexOf(q)] || "";
        const hasContent = imageBase64 || studentAns.length > 10;
        // In failsafe, we can't see the image content, so we give 0 to be strict/safe or tell them to retry.
        // User complained about "not checking". Better to give 0 with "Retry" than fake marks.
        
        return {
            questionId: q.id,
            question: q.question,
            marksAwarded: 0,
            maxMarks: q.maxMarks,
            feedback: hasContent 
                ? "**Marks Obtained:** 0/0 (Pending)\n**Status:** Network Timeout/AI Busy.\n**Action:** Please retry evaluation for accurate marks."
                : "No answer detected.",
            modelAnswer: "To score full marks, write this answer like this:\n[Refer to standard textbook]",
            isZeroMarks: true
        };
    });

    const totalScore = 0;

    return {
      totalScore: totalScore,
      totalMaxMarks,
      evaluations: failsafeEvaluations,
      overallFeedback: "Error: The AI could not process the image in time due to network latency. Please check your internet and try again."
    };
  }
};

export const generateAudioFeedback = async (text: string) => {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash-preview-tts",
      contents: {
        parts: [{ text: `Speak this feedback clearly like a teacher: ${text}` }]
      },
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' }
          }
        }
      }
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (base64Audio) {
       return `data:audio/mp3;base64,${base64Audio}`;
    }
    return null;
  } catch (error) {
    console.error("TTS failed", error);
    return null;
  }
};