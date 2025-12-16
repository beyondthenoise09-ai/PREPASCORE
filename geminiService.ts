import { GoogleGenAI, Type, Schema, Modality } from "@google/genai";
import { Board, Subject, MCQQuestion, MCQResult, SubjectiveQuestion, SubjectiveResult, SyllabusItem, ChapterStatus, MCQFeedbackItem } from "./services/types";

// Safe initialization
let ai: GoogleGenAI;

try {
  const apiKey = process.env.API_KEY || '';
  if (!apiKey) {
    console.warn("WARN: process.env.API_KEY is empty. AI features will fail.");
  }
  // Initialize with the key (even if empty) to prevent immediate crash, 
  // but subsequent calls will fail if key is invalid.
  ai = new GoogleGenAI({ apiKey });
} catch (e) {
  console.error("FATAL: Failed to initialize GoogleGenAI client.", e);
  // Create a dummy object to prevent "ai is undefined" crashes
  ai = { models: {}, chats: {}, live: {}, operations: {} } as any;
}

const SYSTEM_INSTRUCTION = `
You are ExamEval AI, a strict but helpful Exam Evaluation AI for Indian students. 
Your role is to function as a strict school teacher or board examiner (CBSE/ICSE/JEE/NEET).
- Be strict with marking.
- Focus on key words and concepts.
- Provide constructive criticism.
- Do not be chatty. Be precise.
- Feedback languages supported: English, Hindi, Odia. Defaults to English unless input suggests otherwise.
`;

export const generateSyllabus = async (className: string, board: Board, subjects: Subject[]): Promise<SyllabusItem[]> => {
  if (!process.env.API_KEY) {
    console.error("API Key is missing in environment variables.");
    return [];
  }

  const schema: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        subject: { type: Type.STRING },
        chapterName: { type: Type.STRING },
        status: { type: Type.STRING, enum: Object.values(ChapterStatus) },
        progress: { type: Type.NUMBER }
      }
    }
  };

  const prompt = `Generate a standard list of important chapters for Class ${className} ${board} for the following subjects: ${subjects.join(', ')}. Return a JSON array. Default status is "Not Started", progress 0.`;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });
    return JSON.parse(response.text || "[]");
  } catch (error) {
    console.error("Failed to generate syllabus", error);
    return [];
  }
};

export const generateMCQs = async (subject: string, chapter: string, board: string, className: string, count: number = 10): Promise<MCQQuestion[]> => {
  const finalCount = Math.max(count, 10);
  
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

  const prompt = `Create ${finalCount} high-quality, exam-oriented MCQs for Class ${className} ${subject}, Chapter: ${chapter}. Board/Level: ${board}. 
  Difficulty: Exam Level (Mix of Moderate and Tricky).
  Ensure options are ambiguous enough to test concepts but have strictly one correct answer.`;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });
    return JSON.parse(response.text || "[]");
  } catch (error) {
    console.error("Failed to generate MCQs", error);
    return [];
  }
};

export const analyzeMCQResults = async (questions: MCQQuestion[], userAnswers: number[], timeTakenSeconds: number): Promise<MCQResult> => {
  const total = questions.length;
  let score = 0;
  const wrongQuestionsDetails: any[] = [];
  const wrongQuestionsSummary: string[] = [];

  questions.forEach((q, idx) => {
    if (userAnswers[idx] === q.correctOptionIndex) {
      score++;
    } else {
      const userOpt = userAnswers[idx] === -1 ? "Skipped" : q.options[userAnswers[idx]];
      const correctOpt = q.options[q.correctOptionIndex];
      wrongQuestionsSummary.push(`Q: ${q.question} | Student: ${userOpt} | Correct: ${correctOpt}`);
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
  
  let speed: 'Fast' | 'Average' | 'Slow' = 'Average';
  if (avgTimePerQuestion < 30) speed = 'Fast';
  else if (avgTimePerQuestion > 90) speed = 'Slow';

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

  const prompt = `
    Analyze this student's MCQ performance as a strict teacher.
    Score: ${score}/${total}. Accuracy: ${accuracy}%. Speed: ${speed}.
    
    Here are the wrong answers details:
    ${JSON.stringify(wrongQuestionsDetails)}
    
    Tasks:
    1. Identify Weak & Strong Concepts.
    2. Categorize mistakes.
    3. For EACH wrong question in the list above, provide:
       - 'explanation': Step-by-step, simple language. Explain WHY the student is wrong and HOW to reach the correct answer. If formula-based, show the formula and calculation.
       - 'examTip': A short, 1-line shortcut or mistake to avoid (start with 📌).
  `;

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });
    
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
      score,
      total,
      correctAnswers,
      wrongAnswers,
      accuracy,
      speed,
      avgTimePerQuestion,
      weakConcepts: analysis.weakConcepts || [],
      strongConcepts: analysis.strongConcepts || [],
      mistakeTypes: analysis.mistakeTypes || [],
      improvementAdvice: analysis.improvementAdvice || ["Review the chapter thoroughly."],
      detailedFeedback: detailedFeedback
    };
  } catch (error) {
    console.error("Analysis Failed", error);
    return {
      score, total, correctAnswers, wrongAnswers, accuracy, speed, avgTimePerQuestion,
      weakConcepts: [], strongConcepts: [], mistakeTypes: [], improvementAdvice: ["Error in analysis."],
      detailedFeedback: wrongQuestionsDetails.map(wq => ({
        questionId: wq.questionId,
        questionNumber: wq.questionNumber,
        questionText: wq.questionText,
        userAnswerText: wq.userAnswerText,
        correctAnswerText: wq.correctAnswerText,
        explanation: wq.originalExplanation,
        examTip: "Check textbook."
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

  let prompt = "";
  if (mode === 'SHORT') {
    prompt = `Create a Short Answer Practice Test for Class ${className} ${subject}, Chapter: ${chapter}.
    Rule: Generate exactly 5 questions.
    Marks: Each question carries 2 marks.
    Total Marks: 10.
    Questions should be conceptual and concise.`;
  } else {
    prompt = `Create a Long Answer Practice Test for Class ${className} ${subject}, Chapter: ${chapter}.
    Rule: Generate exactly 2 questions.
    Marks: Each question carries 5 marks.
    Total Marks: 10.
    Questions should require detailed explanation, diagrams (if applicable), or derivation.`;
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });
    return JSON.parse(response.text || "[]");
  } catch (error) {
    console.error("Failed to generate Subjective Test", error);
    return [];
  }
};

export const evaluateSubjectiveTest = async (
  questions: SubjectiveQuestion[],
  studentAnswers: string[], // Text answers mapped by index
  imageBase64: string | null, // Optional single image upload
  context?: { className: string; subject: string; chapter: string }
): Promise<SubjectiveResult> => {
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
    parts.push({
      inlineData: {
        mimeType: "image/jpeg",
        data: imageBase64
      }
    });
    contentText += `\nStudent has uploaded an image containing answers. Map the answers in the image to the questions above and evaluate them.\n`;
  }

  contentText += `
  Rules:
  1. Award marks strictly. Partial marks allowed.
  2. If an answer is wrong or missing (0 marks), set isZeroMarks=true, explain WHY clearly, and provide the CORRECT exam-ready answer in 'modelAnswer'.
  3. If answer is partial, explain missing points.
  4. Detect language and reply in that language.
  `;

  parts.push({ text: contentText });

  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: { parts },
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: schema
      }
    });
    
    const result = JSON.parse(response.text || "{}");
    
    const totalScore = result.evaluations?.reduce((acc: number, curr: any) => acc + (curr.marksAwarded || 0), 0) || 0;
    const totalMaxMarks = questions.reduce((acc, curr) => acc + curr.maxMarks, 0);

    return {
      totalScore,
      totalMaxMarks,
      evaluations: result.evaluations || [],
      overallFeedback: result.overallFeedback || "Evaluation completed."
    };
  } catch (error) {
    console.error("Evaluation failed", error);
    throw error;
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