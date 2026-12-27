import { Button } from "@/components/ui/button";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { drawConnectors, drawLandmarks } from "@mediapipe/drawing_utils";
import { POSE_CONNECTIONS } from "@mediapipe/pose";
import { generateProfessionalMotion, getPhaseForFrame, ProfessionalFrame } from "../utils/professionalMotionGenerator";
import { detectThrowingPhase, getPhaseMiddleFrame, type MotionPhase } from "../utils/phaseDetection";
import { calculateRotation, formatWeightDistribution, formatSpineAngle, formatRotationAngle, formatRotationWithSide } from "../utils/rotationCalculations";
import { detectMotionType } from "../components/Hologram3D";
import ProductionHologram from "../components/ProductionHologram";
import { resolveProductionMocap } from "@/lib/productionMocap";
import { useCloudStorage } from "@/hooks/useCloudStorage";
import TrackingFailure from "@/components/TrackingFailure";
import { hasValidPoseFrames } from "@/lib/captureSafety";

interface ReplayProps {
  recordedFrames: Array<{
    timestamp: number;
    landmarks: any[];
    metrics: {
      hipRotation: number;
      shoulderRotation: number;
      rightElbowAngle: number;
      leftElbowAngle: number;
      rightKneeFlexion: number;
      leftKneeFlexion: number;
      spineAngle: number;
      rightShoulderAngle: number;
      leftShoulderAngle: number;
      footPositioning: number;
      weightTransfer: number;
    };
    visibility?: {
      hipRotation: boolean;
      shoulderRotation: boolean;
      rightElbow: boolean;
      leftElbow: boolean;
      rightKnee: boolean;
      leftKnee: boolean;
      spineAngle: boolean;
      weightTransfer: boolean;
    };
  }>;
  professionalReference: any;
  motionName: string;
  onBack: () => void;
  detailedAnalysis?: any; // Optional detailed analysis data
  selectedReps?: number; // Number of reps user selected for workout mode
  videoUrl?: string | null; // URL of the recorded video
  referenceOnly?: boolean; // Explicit transport-only entry: no athlete data or score.
}

export default function Replay(props: ReplayProps) {
  // Keep invalid athlete sessions outside all playback/scoring/storage/export effects.
  if (!props.referenceOnly && !hasValidPoseFrames(props.recordedFrames)) {
    return <div className="min-h-screen bg-[#0a0e1a] text-white p-6"><TrackingFailure onRetry={props.onBack} /></div>;
  }
  return <ValidReplay {...props} />;
}

function ValidReplay({ recordedFrames, professionalReference, motionName, onBack, detailedAnalysis, selectedReps = 1, videoUrl, referenceOnly = false }: ReplayProps) {
  const rawMocap = resolveProductionMocap(motionName, window.location.pathname);
  const cloudStorage = useCloudStorage();
  const userCanvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const proCanvasRef = useRef<HTMLCanvasElement>(null);
  const hologramContainerRef = useRef<HTMLDivElement>(null);
  const [use3DHologram, setUse3DHologram] = useState(true); // Toggle between 2D and 3D rendering
  const [isHologramLoaded, setIsHologramLoaded] = useState(false);
  const [hologramFailed, setHologramFailed] = useState(false);
  const [hologramAttempt, setHologramAttempt] = useState(0);
  const activeHologramAttempt = useRef<number | null>(hologramAttempt);
  activeHologramAttempt.current = hologramAttempt;
  useEffect(() => {
    activeHologramAttempt.current = hologramAttempt;
    return () => {
      if (activeHologramAttempt.current === hologramAttempt) activeHologramAttempt.current = null;
    };
  }, [hologramAttempt]);
  
  const [isPlaying, setIsPlaying] = useState(false); // Wait for hologram to load
  const [currentFrameIndex, setCurrentFrameIndex] = useState(0);
  const [isRightHanded, setIsRightHanded] = useState(true); // Toggle for left/right handed
  const [currentPhase, setCurrentPhase] = useState<MotionPhase>("Neutral");
  const [phaseInstruction, setPhaseInstruction] = useState("Ball near chest, stand sideways, weight balanced");
  const [rotationAngle, setRotationAngle] = useState(0); // 3D rotation angle in degrees (-180 to 180)
  const [playbackSpeed, setPlaybackSpeed] = useState(1); // Playback speed multiplier (0.25x, 0.5x, 0.75x, 1x)
  const [showSaveConfirmation, setShowSaveConfirmation] = useState(false);
  const [savedSessionCount, setSavedSessionCount] = useState(0);
  
  // Rep tracking state
  const [currentRep, setCurrentRep] = useState(1); // Current rep number (1-indexed)
  const [repScores, setRepScores] = useState<Array<{
    repNumber: number;
    score: number;
    peakMetrics: {
      hipRotation: number;
      shoulderRotation: number;
      rightElbowAngle: number;
      leftElbowAngle: number;
      rightKneeFlexion: number;
      leftKneeFlexion: number;
      spineAngle: number;
      weightTransfer: number;
    };
  }>>([]); // Scores for each completed rep
  const [showRepSummary, setShowRepSummary] = useState(false); // Show summary at end of all reps
  
  // Video Export State
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportResult, setExportResult] = useState<{ blob: Blob, filename: string } | null>(null); // Store result for manual sharing
  // Default to vertical on mobile devices, landscape on desktop
  const [exportFormat, setExportFormat] = useState<'landscape' | 'vertical'>(
    window.innerWidth < 768 ? 'vertical' : 'landscape'
  );
  const exportCanvasRef = useRef<HTMLCanvasElement>(null);
  
  // Manual Timeline Editor State
  const [manualBoundaries, setManualBoundaries] = useState<Record<number, { start: number, end: number }>>({});
  
  const currentRepPeaks = useRef({
    hipRotation: 0,
    shoulderRotation: 0,
    rightElbowAngle: 0,
    leftElbowAngle: 0,
    rightKneeFlexion: 0,
    leftKneeFlexion: 0,
    spineAngle: 0,
    weightTransfer: 0
  }); // Peak values for current rep
  
  // Get rep boundaries from detailed analysis (if multiple reps detected)
  const repBoundaries = detailedAnalysis?.repBoundaries || [];
  
// Calculate current rep's frame range
  const getCurrentRepFrames = () => {
    // 1. Check for manual overrides first
    if (manualBoundaries[currentRep]) {
      const { start, end } = manualBoundaries[currentRep];
      return recordedFrames.slice(start, end + 1);
    }
  
    // 2. If we have explicit boundaries, use them
    if (repBoundaries.length > 0) {
      const boundary = repBoundaries.find((b: any) => b.repNumber === currentRep);
      if (boundary) {
        // Ensure indices are within bounds
        const start = Math.max(0, boundary.startFrame);
        const end = Math.min(recordedFrames.length - 1, boundary.endFrame);
        
        if (start <= end) {
          return recordedFrames.slice(start, end + 1);
        }
      }
    }
    
    // 3. Fallback: use all frames
    return recordedFrames;
  };
	  
	  const currentRepFrames = getCurrentRepFrames();
  
  // Generate professional motion sequence (same length as current rep)
  // Regenerate when currentRep changes to match new rep segment length
  const [professionalFrames, setProfessionalFrames] = useState<ProfessionalFrame[]>(
    generateProfessionalMotion(currentRepFrames.length, "football-throw")
  );
  
  // Regenerate professional frames when rep changes
  useEffect(() => {
    setProfessionalFrames(generateProfessionalMotion(currentRepFrames.length, "football-throw"));
  }, [currentRep, currentRepFrames.length]);

  // Calculate current professional frame for rendering
  const proFrame = professionalFrames[Math.min(currentFrameIndex, professionalFrames.length - 1)];
  
  const animationFrameRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  
  // Calculate score for a rep based on peak metrics
  const calculateRepScore = (peaks: typeof currentRepPeaks.current) => {
    // Simple scoring: average of how close each metric is to professional reference
    const proRef = professionalReference || {};
    let totalScore = 0;
    let metricCount = 0;
    
    // Score each metric based on distance from professional average
    const scoreMetric = (userValue: number, proValue: number, tolerance: number = 20) => {
      const diff = Math.abs(userValue - proValue);
      if (diff <= 10) return 100; // Perfect alignment
      if (diff <= tolerance) return 90 - ((diff - 10) * 2); // Close
      return Math.max(0, 70 - ((diff - tolerance) * 1.5)); // Needs improvement
    };
    
    if (peaks.hipRotation > 0) {
      totalScore += scoreMetric(peaks.hipRotation, proRef.hipRotation || 61, 20);
      metricCount++;
    }
    if (peaks.rightElbowAngle > 0) {
      totalScore += scoreMetric(peaks.rightElbowAngle, proRef.elbowAngle || 100, 15);
      metricCount++;
    }
    if (peaks.spineAngle > 0) {
      totalScore += scoreMetric(peaks.spineAngle, proRef.spineAngle || 23, 10);
      metricCount++;
    }
    if (peaks.weightTransfer > 0) {
      totalScore += scoreMetric(peaks.weightTransfer, proRef.weightTransfer || 70, 15);
      metricCount++;
    }
    
    return metricCount > 0 ? Math.round(totalScore / metricCount) : 0;
  };
  
  // Save current rep score and reset peaks for next rep
  const finishCurrentRep = () => {
    const score = calculateRepScore(currentRepPeaks.current);
    setRepScores(prev => [...prev, {
      repNumber: currentRep,
      score,
      peakMetrics: { ...currentRepPeaks.current }
    }]);
    
    // Reset peaks for next rep
    currentRepPeaks.current = {
      hipRotation: 0,
      shoulderRotation: 0,
      rightElbowAngle: 0,
      leftElbowAngle: 0,
      rightKneeFlexion: 0,
      leftKneeFlexion: 0,
      spineAngle: 0,
      weightTransfer: 0
    };
  };
  
  // Playback loop with rep cycling
  useEffect(() => {
    if (!isPlaying) {
      if (videoRef.current) videoRef.current.pause();
      return;
    }
    
    // If we have a video, let the video drive the playback
    if (videoUrl && videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
      
      // Calculate ACTUAL FPS based on video duration and total frames captured
      // This prevents drift if the webcam recorded at 24fps or 15fps instead of 30
      const videoDuration = videoRef.current.duration;
      const totalFrames = recordedFrames.length;
      // Default to 30 if duration is invalid (e.g. Infinity or 0)
      const calculatedFPS = (videoDuration > 0 && totalFrames > 0) 
        ? totalFrames / videoDuration 
        : 30;
      
      // Calculate start frame for current rep
      let startFrame = 0;
      let endFrame = recordedFrames.length - 1;
      
      if (repBoundaries.length > 0) {
        const boundary = repBoundaries.find((b: any) => b.repNumber === currentRep);
        if (boundary) {
          startFrame = boundary.startFrame;
          endFrame = boundary.endFrame;
        }
      } else if (manualBoundaries[currentRep]) {
        startFrame = manualBoundaries[currentRep].start;
        endFrame = manualBoundaries[currentRep].end;
      } else {
        // Fallback: Estimate start frame based on previous reps length if no boundaries
        const firstFrame = currentRepFrames[0];
        const indexInFull = recordedFrames.indexOf(firstFrame);
        if (indexInFull !== -1) {
          startFrame = indexInFull;
          endFrame = startFrame + currentRepFrames.length - 1;
        }
      }
      
      // Sync video to start of rep if we just started playing or changed reps
      const startTime = startFrame / calculatedFPS;
      const endTime = endFrame / calculatedFPS;
      
      // Check if we need to seek (if current time is far from start time AND we are not already inside the rep range)
      // We only force seek if we are OUTSIDE the rep range or just starting playback from a stopped state
      const currentTime = videoRef.current.currentTime;
      const isInsideRep = currentTime >= startTime && currentTime <= endTime;
      
      // Only seek if we are outside the rep range (e.g. switched reps)
      // We REMOVED the check for "beginning and just hit play" because it was forcing a reset to start
      // when the user scrubbed to a point near the start but not exactly 0.
      // Now we trust that if isInsideRep is true, we should just play from there.
      const needsSeek = !isInsideRep;
      
      if (needsSeek) {
         // Pause and seek first
         videoRef.current.pause();
         videoRef.current.currentTime = startTime;
         
         // Wait for seek to complete before playing
         const handleSeeked = () => {
           if (videoRef.current && isPlaying) {
             videoRef.current.play().catch(e => console.error("Video play failed:", e));
             videoRef.current.removeEventListener('seeked', handleSeeked);
           }
         };
         
         videoRef.current.addEventListener('seeked', handleSeeked);
      } else {
         // Already at correct time or inside the rep, just play
         videoRef.current.play().catch(e => console.error("Video play failed:", e));
      }
      
      // Create a closure to capture startFrame and FPS
      const currentStartFrame = startFrame;
      const currentFPS = calculatedFPS;

      const updateFrameFromVideo = () => {
        if (!videoRef.current || !isPlaying) return;
        
        const currentTime = videoRef.current.currentTime;
        // Calculate frame index relative to the START of this rep
        // Skeleton sync offset: set to 0 for direct 1:1 mapping between video time and skeleton frame
        // Previously set to 4 which caused visible delay between skeleton and user motion
        const SYNC_OFFSET_FRAMES = 0; 
        
        const absoluteFrameIndex = Math.floor(currentTime * currentFPS);
        const relativeFrameIndex = absoluteFrameIndex - currentStartFrame - SYNC_OFFSET_FRAMES;
        
        if (relativeFrameIndex >= 0 && relativeFrameIndex < currentRepFrames.length) {
          setCurrentFrameIndex(relativeFrameIndex);
          animationFrameRef.current = requestAnimationFrame(updateFrameFromVideo);
        } else if (relativeFrameIndex >= currentRepFrames.length) {
          // End of this rep
          if (currentRep < selectedReps) {
            finishCurrentRep();
            setCurrentRep(r => r + 1);
            setCurrentFrameIndex(0); // Reset for next rep
            // Video will be seeked in next effect cycle
          } else {
            finishCurrentRep();
            setIsPlaying(false);
            setShowRepSummary(true);
          }
        } else {
           // Video is before the start of this rep (seeking...)
           // Force frame index to 0 while seeking/waiting
           setCurrentFrameIndex(0);
           animationFrameRef.current = requestAnimationFrame(updateFrameFromVideo);
        }
      };
      
      animationFrameRef.current = requestAnimationFrame(updateFrameFromVideo);
    } else {
      // Fallback to timer-based playback if no video
      const frameRate = 30;
      const frameDuration = (1000 / frameRate) / playbackSpeed;
      
      const playFrame = (timestamp: number) => {
        if (timestamp - lastFrameTimeRef.current >= frameDuration) {
          setCurrentFrameIndex(prev => {
            if (prev >= currentRepFrames.length - 1) {
              if (currentRep < selectedReps) {
                finishCurrentRep();
                setCurrentRep(r => r + 1);
                return 0;
              } else {
                finishCurrentRep();
                setIsPlaying(false);
                setShowRepSummary(true);
                return 0;
              }
            }
            return prev + 1;
          });
          lastFrameTimeRef.current = timestamp;
        }
        
        if (isPlaying) {
          animationFrameRef.current = requestAnimationFrame(playFrame);
        }
      };
      
      animationFrameRef.current = requestAnimationFrame(playFrame);
    }
    
    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
      if (videoRef.current) {
        videoRef.current.pause();
      }
    };
  }, [isPlaying, currentRepFrames.length, playbackSpeed, currentRep, selectedReps, videoUrl]);
  
  // Detect current phase for display (but don't lock hologram to it)
  useEffect(() => {
    if (!currentRepFrames[currentFrameIndex]) return;
    
    const currentFrame = currentRepFrames[currentFrameIndex];
    
    // Detect which phase the user is currently in
    const phaseInfo = getPhaseForFrame(currentFrameIndex, currentRepFrames.length);
    setCurrentPhase(phaseInfo.name as MotionPhase);
    setPhaseInstruction(phaseInfo.instruction);
  }, [currentFrameIndex, currentRepFrames]);
  
  // Render current frame
  useEffect(() => {
    if (!currentRepFrames[currentFrameIndex]) return;
    
    const currentFrame = currentRepFrames[currentFrameIndex];
    
    // Render user motion
    if (userCanvasRef.current) {
      const canvas = userCanvasRef.current;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        
        // Draw user landmarks (filter out face landmarks 0-10 so user can see their face)
        const bodyLandmarks = currentFrame.landmarks.slice(11); // Only body landmarks (11-32)
        
        // Draw connections (POSE_CONNECTIONS automatically handles body connections)
        drawConnectors(ctx, currentFrame.landmarks, POSE_CONNECTIONS, {
          color: '#00ff00',
          lineWidth: 2
        });
        
        // Draw only body landmark points (skip face)
        currentFrame.landmarks.forEach((landmark: any, index: number) => {
          if (index >= 11) { // Only draw body landmarks
            ctx.beginPath();
            ctx.arc(landmark.x * canvas.width, landmark.y * canvas.height, 3, 0, 2 * Math.PI);
            ctx.fillStyle = '#00ff00';
            ctx.fill();
          }
        });
      }
    }
    
    // Render professional hologram (plays through full animation)
    if (proCanvasRef.current && professionalFrames[currentFrameIndex]) {
      const canvas = proCanvasRef.current;
      const ctx = canvas.getContext('2d');
      const proFrame = professionalFrames[currentFrameIndex];
      
      if (ctx && proFrame) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        
        // Draw holographic effect (glowing wireframe) - filter face landmarks
        ctx.shadowBlur = 20;
        ctx.shadowColor = '#ff00ff';
              // Calculate body center (hip midpoint) for rotation pivot
        const leftHip = proFrame.landmarks[23];
        const rightHip = proFrame.landmarks[24];
        const bodyCenterX = (leftHip.x + rightHip.x) / 2;
        const bodyCenterZ = (leftHip.z + rightHip.z) / 2;
        
        // Apply Y-axis rotation around body center (user-controlled viewing angle)
        // Add 180° offset so 0° faces forward (not backward)
        const rotationRad = ((rotationAngle + 180) * Math.PI) / 180;
        const cosTheta = Math.cos(rotationRad);
        const sinTheta = Math.sin(rotationRad);
        
        const rotatedLandmarks = proFrame.landmarks.map((lm: any) => {
          // Translate to body center
          const relX = lm.x - bodyCenterX;
          const relZ = lm.z - bodyCenterZ;
          
          // Rotate around Y-axis: x' = x*cos(θ) + z*sin(θ), z' = -x*sin(θ) + z*cos(θ)
          const rotatedX = relX * cosTheta + relZ * sinTheta;
          const rotatedZ = -relX * sinTheta + relZ * cosTheta;
          
          // Translate back
          return {
            ...lm,
            x: rotatedX + bodyCenterX,
            z: rotatedZ + bodyCenterZ
          };
        });
        
        // Normalize coordinates to fix proportions and centering
        // Find bounding box
        const allX = rotatedLandmarks.map((lm: any) => lm.x);
        const allY = rotatedLandmarks.map((lm: any) => lm.y);
        const minX = Math.min(...allX);
        const maxX = Math.max(...allX);
        const minY = Math.min(...allY);
        const maxY = Math.max(...allY);
        
        const width = maxX - minX;
        const height = maxY - minY;
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        
        // Normalize to 0.2-0.8 range (centered with padding)
        const normalizedLandmarks = rotatedLandmarks.map((lm: any) => ({
          ...lm,
          x: 0.5 + ((lm.x - centerX) / width) * 0.6,  // Scale to 60% of canvas width
          y: 0.5 + ((lm.y - centerY) / height) * 0.6  // Scale to 60% of canvas height
        }));
        
        // No mirroring needed - MediaPipe coordinates are correct as-is
        // The rotation control handles viewing angle
        const mirroredLandmarks = normalizedLandmarks;
        
        // Apply 3D perspective transformation with MINIMAL scaling to maintain proportions
        const transformedLandmarks = mirroredLandmarks.map((lm: any, index: number) => {
          const depth = lm.z || 0;
          
          // Isometric projection: shift x based on z-depth
          const perspectiveShift = depth * 0.3;
          const projectedX = lm.x + perspectiveShift;
          
          // NO scaling - keep hologram stationary
          const scale = 1.0;
          
          // Opacity based on depth (subtle)
          const opacity = Math.max(0.7, Math.min(1.0, 1.0 - depth * 0.3));
          
          // Magenta/Purple color with depth-based brightness
          const brightness = Math.max(0.7, Math.min(1.0, 1.0 - depth * 0.3));
          const r = Math.floor(255 * brightness);
          const g = Math.floor(0 * brightness);
          const b = Math.floor(255 * brightness);
          
          return {
            ...lm,
            x: projectedX,
            y: lm.y,
            scale,
            opacity,
            depth,
            color: { r, g, b }
          };
        });
        
        // Draw connections with depth-based styling
        // We need to manually draw connections to apply depth effects
        const connections = [
          [11, 13], [13, 15], // Left arm
          [12, 14], [14, 16], // Right arm
          [11, 12], // Shoulders
          [11, 23], [12, 24], // Torso
          [23, 24], // Hips
          [23, 25], [25, 27], // Left leg
          [24, 26], [26, 28], // Right leg
        ];
        
        connections.forEach(([startIdx, endIdx]) => {
          const start = transformedLandmarks[startIdx];
          const end = transformedLandmarks[endIdx];
          
          if (start && end) {
            const avgOpacity = (start.opacity + end.opacity) / 2;
            const avgDepth = (start.depth + end.depth) / 2;
            const avgColor = {
              r: Math.floor((start.color.r + end.color.r) / 2),
              g: Math.floor((start.color.g + end.color.g) / 2),
              b: Math.floor((start.color.b + end.color.b) / 2)
            };
            
            ctx.beginPath();
            ctx.moveTo(start.x * canvas.width, start.y * canvas.height);
            ctx.lineTo(end.x * canvas.width, end.y * canvas.height);
            
            // Depth-based color gradient - UNIFORM thickness
            ctx.strokeStyle = `rgba(${avgColor.r}, ${avgColor.g}, ${avgColor.b}, ${avgOpacity})`;
            ctx.lineWidth = 3; // Uniform line width
            ctx.stroke();
          }
        });
        
        // Draw ALL landmark points (matching user's style with visible dots)
        transformedLandmarks.forEach((landmark: any, index: number) => {
          // Draw all 33 landmarks as visible dots (like user's green skeleton)
          const radius = 5 * (landmark.scale || 1.0); // Scale with depth
          
          ctx.beginPath();
          ctx.arc(landmark.x * canvas.width, landmark.y * canvas.height, radius, 0, 2 * Math.PI);
          
          // Magenta/Purple fill (professional reference color)
          ctx.fillStyle = `rgba(${landmark.color.r}, ${landmark.color.g}, ${landmark.color.b}, ${landmark.opacity})`;
          ctx.fill();
          
          // Cyan outline for depth (brighter for closer landmarks)
          const outlineOpacity = landmark.depth < 0 ? landmark.opacity : landmark.opacity * 0.6;
          ctx.strokeStyle = `rgba(0, 255, 255, ${outlineOpacity})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        });
        
        ctx.shadowBlur = 0;
      }
    }
  }, [currentFrameIndex, recordedFrames, isRightHanded, rotationAngle]);
  
  const togglePlayPause = () => {
    setIsPlaying(!isPlaying);
  };
  
  const skipBackward = () => {
    setCurrentFrameIndex(Math.max(0, currentFrameIndex - 30));
  };
  
  const skipForward = () => {
    setCurrentFrameIndex(Math.min(recordedFrames.length - 1, currentFrameIndex + 30));
  };
  
  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newIndex = parseInt(e.target.value);
    setCurrentFrameIndex(newIndex);
    setIsPlaying(false);
    
    // Immediately seek video to the scrubbed position
    if (videoRef.current && videoUrl) {
      const videoDuration = videoRef.current.duration;
      const totalFrames = recordedFrames.length;
      const calculatedFPS = (videoDuration > 0 && totalFrames > 0) 
        ? totalFrames / videoDuration 
        : 30;
        
      // Calculate start frame for current rep to determine absolute frame index
      let startFrame = 0;
      if (repBoundaries.length > 0) {
        const boundary = repBoundaries.find((b: any) => b.repNumber === currentRep);
        if (boundary) startFrame = boundary.startFrame;
      } else if (manualBoundaries[currentRep]) {
        startFrame = manualBoundaries[currentRep].start;
      } else {
        // Fallback logic matching the playback loop
        const firstFrame = currentRepFrames[0];
        const indexInFull = recordedFrames.indexOf(firstFrame);
        if (indexInFull !== -1) startFrame = indexInFull;
      }
      
      // Calculate absolute frame index (start of rep + relative index)
      const absoluteFrameIndex = startFrame + newIndex;
      const newTime = absoluteFrameIndex / calculatedFPS;
      
      if (isFinite(newTime)) {
        videoRef.current.currentTime = newTime;
      }
    }
  };
  
  const handleSaveSession = async () => {
    if (referenceOnly || !hasValidPoseFrames(recordedFrames)) return;
    try {
      const result = await cloudStorage.saveSession({
        motionName,
        duration: (recordedFrames.length / 30).toFixed(1),
        frameCount: recordedFrames.length,
        detailedAnalysis,
      });
      
      // Show success confirmation
      const sessions = cloudStorage.sessions;
      setSavedSessionCount(sessions.length + 1);
      setShowSaveConfirmation(true);
      
      // Auto-hide after 5 seconds
      setTimeout(() => {
        setShowSaveConfirmation(false);
      }, 5000);
    } catch (error) {
      console.error('Failed to save session:', error);
      // Fallback to localStorage
      const sessionData = {
        id: Date.now().toString(),
        timestamp: new Date().toISOString(),
        motionName,
        recordedFrames,
        detailedAnalysis,
        duration: (recordedFrames.length / 30).toFixed(1),
        frameCount: recordedFrames.length
      };
      const existingSessions = JSON.parse(localStorage.getItem('alignedSessions') || '[]');
      existingSessions.push(sessionData);
      localStorage.setItem('alignedSessions', JSON.stringify(existingSessions));
      setSavedSessionCount(existingSessions.length);
      setShowSaveConfirmation(true);
      setTimeout(() => setShowSaveConfirmation(false), 5000);
    }
  };

  const downloadVideo = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const shareVideo = async () => {
    if (!exportResult) return;
    
    const { blob, filename } = exportResult;
    const file = new File([blob], filename, { type: blob.type });
    
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'My Aligned Session',
          text: `Check out my ${motionName} form analysis on Aligned!`,
        });
      } catch (error) {
        console.error('Error sharing:', error);
      }
    } else {
      // Fallback to download if share not supported
      downloadVideo(blob, filename);
    }
  };

  const handleExportVideo = async () => {
    if (referenceOnly || !hasValidPoseFrames(recordedFrames)) return;
    if (!videoRef.current || !exportCanvasRef.current || isExporting) return;
    
    setIsExporting(true);
    setExportProgress(0);
    
    // Pause playback during export
    setIsPlaying(false);
    videoRef.current.pause();
    
    const canvas = exportCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    
    // Set canvas size based on format
    if (exportFormat === 'vertical') {
      canvas.width = 1080;
      canvas.height = 1920;
    } else {
      canvas.width = 1920;
      canvas.height = 1080;
    }
    
    // Create MediaRecorder with best supported MIME type
    const stream = canvas.captureStream(30); // 30 FPS
    
    let mimeType = 'video/webm;codecs=vp9';
    if (MediaRecorder.isTypeSupported('video/mp4')) {
      mimeType = 'video/mp4';
    } else if (MediaRecorder.isTypeSupported('video/webm;codecs=h264')) {
      mimeType = 'video/webm;codecs=h264'; // Better compatibility than VP9
    }
    
    const mediaRecorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 5000000 // 5 Mbps
    });
    
    const chunks: Blob[] = [];
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    
    mediaRecorder.onstop = async () => {
      const blob = new Blob(chunks, { type: mimeType });
      const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
      const filename = `aligned-session-${motionName}-${new Date().toISOString().slice(0,10)}.${ext}`;
      
      // Store result and show dialog instead of auto-action
      // This ensures we have a user gesture for sharing
      setExportResult({ blob, filename });
      setIsExporting(false);
      setExportProgress(0);
    };

    mediaRecorder.start();
    
    // Frame-by-frame rendering loop
    // EXPORT STRATEGY: BEST REP ONLY
    // Find the rep with the highest score and export only that one.
    let framesToExport = currentRepFrames;
    let bestRepScore = 0;
    
    if (detailedAnalysis?.repScores && detailedAnalysis.repScores.length > 0) {
      // Find best rep
      const bestRep = detailedAnalysis.repScores.reduce((prev: any, current: any) => {
        return (prev.score > current.score) ? prev : current;
      });
      
      bestRepScore = bestRep.score;
      console.log(`🏆 Best Rep: ${bestRep.repNumber} (Score: ${bestRepScore})`);
      
      // Find boundary for best rep
      if (detailedAnalysis.repBoundaries) {
        const boundary = detailedAnalysis.repBoundaries.find((b: any) => b.repNumber === bestRep.repNumber);
        if (boundary) {
          const start = Math.max(0, boundary.startFrame);
          const end = Math.min(recordedFrames.length - 1, boundary.endFrame);
          if (start <= end) {
            framesToExport = recordedFrames.slice(start, end + 1);
          }
        }
      }
    } else {
      console.log(`🎬 Exporting current rep (no scores found)`);
    }

    const totalFrames = framesToExport.length;
    const outroFrames = 90; // INCREASED to 3 seconds (90 frames) to ensure it's not cut off
    const totalExportFrames = totalFrames + outroFrames;
    
    const videoElement = videoRef.current;
    const originalTime = videoElement.currentTime;
    
    // Calculate FPS based on FULL recording to ensure correct timing
    const videoDuration = videoElement.duration;
    const fullTotalFrames = recordedFrames.length;
    const calculatedFPS = (videoDuration > 0 && fullTotalFrames > 0) ? fullTotalFrames / videoDuration : 30;
    
    // Pre-load logo for outro
    const outroLogoImg = new Image();
    outroLogoImg.src = '/aligned-logo-v2.png';
    
    // Helper to draw a single frame
    const drawFrame = async (frameIndex: number) => {
      if (frameIndex >= totalExportFrames) {
        // Ensure we capture the last frame before stopping
        setTimeout(() => {
          mediaRecorder.stop();
          // Restore original state
          videoElement.currentTime = originalTime;
        }, 500); // Small buffer to ensure last chunk is flushed
        return;
      }
      
      setExportProgress(Math.round((frameIndex / totalExportFrames) * 100));
      
      // Check if we are in the outro phase
      if (frameIndex >= totalFrames) {
        // Outro Animation
        const outroProgress = (frameIndex - totalFrames) / outroFrames;
        
        // Background
        ctx.fillStyle = '#0a0e27'; // Match home screen / hologram background
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        
        // Use pre-loaded logo image
        if (outroLogoImg.complete) {
           // Fade in and scale up effect
           ctx.globalAlpha = Math.min(1, outroProgress * 2); // Fade in over first half
           
           const scale = 0.8 + (outroProgress * 0.2); // Scale from 0.8 to 1.0
           const logoW = (exportFormat === 'vertical' ? 800 : 600) * scale;
           const logoH = (logoW / 3.5); // Approx aspect ratio
           
           const centerX = canvas.width / 2;
           const centerY = canvas.height / 2;
           
           ctx.drawImage(
             outroLogoImg, 
             centerX - logoW/2, 
             centerY - logoH/2, 
             logoW, 
             logoH
           );
           
           // Reset alpha
           ctx.globalAlpha = 1.0;
           
           // "Analyzed by" text
           ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, outroProgress * 3)})`;
           ctx.font = 'bold 40px Inter, sans-serif'; // Increased font size
           ctx.textAlign = 'center';
           ctx.fillText('Analyzed by', centerX, centerY - logoH/2 - 50);
           ctx.textAlign = 'left'; // Reset
        } else {
           // Fallback text if logo fails
           ctx.fillStyle = 'white';
           ctx.font = 'bold 60px Inter, sans-serif';
           ctx.textAlign = 'center';
           ctx.fillText('Aligned', canvas.width/2, canvas.height/2);
        }
        
        // Continue to next frame immediately (no seek needed)
        requestAnimationFrame(() => drawFrame(frameIndex + 1));
        return;
      }
      
      // Normal Video Frame Rendering
      
      // 1. Seek video to correct time
      // We need to find the GLOBAL frame index to calculate the correct time in the video
      const currentFrame = framesToExport[frameIndex];
      const globalFrameIndex = recordedFrames.indexOf(currentFrame);
      
      // Fallback to local index if not found (shouldn't happen)
      const effectiveIndex = globalFrameIndex !== -1 ? globalFrameIndex : frameIndex;
      
      const time = effectiveIndex / calculatedFPS;
      videoElement.currentTime = time;
      
      // Update the UI state to trigger Hologram update
      // We must pass the RELATIVE index within the rep for the UI to show the correct metrics for this rep?
      // No, setCurrentFrameIndex expects an index into `professionalFrames`?
      // Wait, `currentFrameIndex` is used to index `professionalFrames` in the render loop:
      // `const proFrame = professionalFrames[Math.min(currentFrameIndex, professionalFrames.length - 1)];`
      // `professionalFrames` is generated based on `currentRepFrames.length`.
      // So `currentFrameIndex` should be 0..currentRepFrames.length-1.
      // So passing `frameIndex` (which is 0..totalFrames-1) is CORRECT for `currentRepFrames`.
      setCurrentFrameIndex(frameIndex);
      
      // Wait for seek to complete AND for React/Three.js to update
      await new Promise<void>(resolve => {
        const onSeeked = () => {
          videoElement.removeEventListener('seeked', onSeeked);
          // Add a small delay to allow React to render the Hologram update
          setTimeout(resolve, 100); 
        };
        videoElement.addEventListener('seeked', onSeeked);
      });
      
      // 2. Clear canvas
      ctx.fillStyle = '#0a0e27'; // Match home screen / hologram background
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      
      // Layout Configuration
      let userX = 0, userY = 0, userW = 0, userH = 0;
      let holoX = 0, holoY = 0, holoW = 0, holoH = 0;
      
      if (exportFormat === 'vertical') {
        // Vertical Stack: User Top, Hologram Bottom
        userX = 0; userY = 0; userW = 1080; userH = 960;
        holoX = 0; holoY = 960; holoW = 1080; holoH = 960;
      } else {
        // Landscape Side-by-Side: User Left, Hologram Right
        userX = 0; userY = 0; userW = 960; userH = 1080;
        holoX = 960; holoY = 0; holoW = 960; holoH = 1080;
      }

      // 3. Draw User Video
      const videoAspect = videoElement.videoWidth / videoElement.videoHeight;
      let drawWidth = userW;
      let drawHeight = userW / videoAspect;
      
      if (drawHeight > userH) {
        drawHeight = userH;
        drawWidth = userH * videoAspect;
      }
      
      const xOffset = userX + (userW - drawWidth) / 2;
      const yOffset = userY + (userH - drawHeight) / 2;
      
      ctx.save();
      // NO MIRROR for export (Observer View)
      // We draw normally so text/logos on shirt are readable and it matches standard video playback
      ctx.translate(xOffset, yOffset);
      ctx.drawImage(videoElement, 0, 0, drawWidth, drawHeight);
      ctx.restore();
      
      // 4. Draw Skeleton Overlay
      const frame = framesToExport[frameIndex];
      if (frame && frame.landmarks) {
        ctx.save();
        // MATCH VIDEO TRANSFORM (No Mirror)
        ctx.translate(xOffset, yOffset);
        
        // Draw connections
        ctx.strokeStyle = '#00ff00';
        ctx.lineWidth = 4; // Thicker lines for visibility
        
        POSE_CONNECTIONS.forEach(([start, end]) => {
          const startPoint = frame.landmarks[start];
          const endPoint = frame.landmarks[end];
          
          // Use slightly lower visibility threshold for export to ensure continuity
          if (startPoint && endPoint && 
              (startPoint.visibility ?? 0) > 0.3 && (endPoint.visibility ?? 0) > 0.3) {
            ctx.beginPath();
            ctx.moveTo(startPoint.x * drawWidth, startPoint.y * drawHeight);
            ctx.lineTo(endPoint.x * drawWidth, endPoint.y * drawHeight);
            ctx.stroke();
          }
        });
        
        // Draw landmarks
        ctx.fillStyle = '#00ff00';
        frame.landmarks.forEach((landmark: any, i: number) => {
          // Skip face landmarks (0-10)
          if (i >= 11 && (landmark.visibility ?? 0) > 0.3) {
            ctx.beginPath();
            ctx.arc(landmark.x * drawWidth, landmark.y * drawHeight, 6, 0, 2 * Math.PI);
            ctx.fill();
          }
        });
        
        ctx.restore();
      }
      
      // 5. Draw 3D Hologram (Right Side / Bottom)
      // We capture the actual 3D canvas content
      
      // Fill background first
      ctx.fillStyle = '#0a0e27'; // Deep dark blue matching Hologram3D background
      ctx.fillRect(holoX, holoY, holoW, holoH);
      
      // Find the 3D canvas
      // We need to find the canvas inside the Hologram3D component
      // We use a specific ID that we'll add to Hologram3D
      const hologramCanvas = document.getElementById('hologram-3d-canvas') as HTMLCanvasElement ||
                             document.querySelector('canvas[data-engine^="three.js"]') as HTMLCanvasElement;
      
      if (hologramCanvas) {
        // Draw the 3D canvas content
        // We need to maintain aspect ratio
        const holoAspect = hologramCanvas.width / hologramCanvas.height;
        let drawHoloW = holoW;
        let drawHoloH = holoW / holoAspect;
        
        // Fit within the box
        if (drawHoloH > holoH) {
          drawHoloH = holoH;
          drawHoloW = holoH * holoAspect;
        }
        
        // Center it
        const holoOffsetX = holoX + (holoW - drawHoloW) / 2;
        const holoOffsetY = holoY + (holoH - drawHoloH) / 2;
        
        ctx.drawImage(hologramCanvas, holoOffsetX, holoOffsetY, drawHoloW, drawHoloH);
      } else {
        // Fallback if 3D canvas not found (shouldn't happen if visible)
        // Draw a placeholder
        ctx.fillStyle = '#1a1f2e';
        ctx.fillRect(holoX, holoY, holoW, holoH);
        ctx.fillStyle = '#4ECDC4';
        ctx.font = '40px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Hologram View', holoX + holoW/2, holoY + holoH/2);
        
        // Try to draw the 2D skeleton as a backup
        const proFrame = professionalFrames[Math.min(frameIndex, professionalFrames.length - 1)];
        if (proFrame) {
           ctx.save();
           ctx.translate(holoX, holoY);
           // ... (simplified 2D drawing code could go here if needed)
           ctx.restore();
        }
      }
      
      // 6. Draw Branding / Overlay Text
      // Load logo image if not already loaded (we'll use a simple text fallback if image isn't ready, but ideally pre-load)
      const logoImg = new Image();
      logoImg.src = '/aligned-logo-v2.png';
      
      if (logoImg.complete) {
         const logoW = 200;
         const logoH = 60; // approx aspect ratio
         ctx.drawImage(logoImg, 50, 30, logoW, logoH);
      } else {
         ctx.fillStyle = 'white';
         ctx.font = 'bold 40px Inter, sans-serif';
         ctx.fillText('Aligned', 50, 60);
      }
      
      ctx.fillStyle = 'white';
      ctx.font = '30px Inter, sans-serif';
      ctx.fillText(motionName, 50, 110);
      
      // Draw Score Badge if applicable
      if (bestRepScore >= 80) {
        const text = bestRepScore >= 95 ? "✨ Perfect Alignment!" : "🌟 Great Alignment!";
        const color = bestRepScore >= 95 ? "#4ECDC4" : "#FFD166"; // Cyan or Gold
        
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = 15;
        ctx.fillStyle = color;
        ctx.font = 'bold italic 40px Inter, sans-serif';
        ctx.textAlign = 'center';
        // Draw at bottom center
        ctx.fillText(text, canvas.width / 2, canvas.height - 50);
        ctx.restore();
      }
      
      ctx.fillStyle = '#888';
      ctx.font = '24px Inter, sans-serif';
      
      if (exportFormat === 'vertical') {
        ctx.fillText('User', userX + userW/2 - 30, userY + userH - 30);
        ctx.fillText('Pro Reference', holoX + holoW/2 - 80, holoY + holoH - 30);
      } else {
        ctx.fillText('User', userX + userW/2 - 30, userY + userH - 30);
        ctx.fillText('Pro Reference', holoX + holoW/2 - 80, holoY + holoH - 30);
      }
      
      // Process next frame
      requestAnimationFrame(() => drawFrame(frameIndex + 1));
    };
    
    // Start processing
    drawFrame(0);
  };
  
  const currentMetrics = currentRepFrames[currentFrameIndex]?.metrics;
  const currentVisibility = currentRepFrames[currentFrameIndex]?.visibility;
  const progress = (currentFrameIndex / (currentRepFrames.length - 1)) * 100;
  
  // Track peak metrics for current rep
  useEffect(() => {
    if (!currentMetrics) return;
    
    // Update peaks if current values are higher (only for visible metrics)
    if (currentVisibility?.hipRotation && Math.abs(currentMetrics.hipRotation) > Math.abs(currentRepPeaks.current.hipRotation)) {
      currentRepPeaks.current.hipRotation = currentMetrics.hipRotation;
    }
    if (currentVisibility?.shoulderRotation && Math.abs(currentMetrics.shoulderRotation) > Math.abs(currentRepPeaks.current.shoulderRotation)) {
      currentRepPeaks.current.shoulderRotation = currentMetrics.shoulderRotation;
    }
    if (currentVisibility?.rightElbow && currentMetrics.rightElbowAngle > currentRepPeaks.current.rightElbowAngle) {
      currentRepPeaks.current.rightElbowAngle = currentMetrics.rightElbowAngle;
    }
    if (currentVisibility?.leftElbow && currentMetrics.leftElbowAngle > currentRepPeaks.current.leftElbowAngle) {
      currentRepPeaks.current.leftElbowAngle = currentMetrics.leftElbowAngle;
    }
    if (currentVisibility?.rightKnee && currentMetrics.rightKneeFlexion > currentRepPeaks.current.rightKneeFlexion) {
      currentRepPeaks.current.rightKneeFlexion = currentMetrics.rightKneeFlexion;
    }
    if (currentVisibility?.leftKnee && currentMetrics.leftKneeFlexion > currentRepPeaks.current.leftKneeFlexion) {
      currentRepPeaks.current.leftKneeFlexion = currentMetrics.leftKneeFlexion;
    }
    if (currentVisibility?.spineAngle && Math.abs(currentMetrics.spineAngle) > Math.abs(currentRepPeaks.current.spineAngle)) {
      currentRepPeaks.current.spineAngle = currentMetrics.spineAngle;
    }
    if (currentVisibility?.weightTransfer && currentMetrics.weightTransfer > currentRepPeaks.current.weightTransfer) {
      currentRepPeaks.current.weightTransfer = currentMetrics.weightTransfer;
    }
  }, [currentMetrics, currentVisibility]);
  
  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-900 to-black text-white p-6">
      <div className="max-w-7xl mx-auto">
        {/* Hidden Canvas for Export */}
        <canvas ref={exportCanvasRef} className="hidden" />
        
        {/* Header */}
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 mb-6">
          <div className="flex gap-2 md:gap-3 flex-wrap">
            <Button onClick={onBack} variant="outline" className="text-sm md:text-base">
              ← Back to Analysis
            </Button>
            {!referenceOnly && <>
            <Button onClick={handleSaveSession} className="bg-green-600 hover:bg-green-700 text-sm md:text-base">
              💾 Save Session
            </Button>
            <div className="flex items-center gap-2 bg-slate-800 rounded-lg p-1">
              <Button 
                onClick={() => setExportFormat('landscape')}
                variant={exportFormat === 'landscape' ? 'default' : 'ghost'}
                size="sm"
                className={exportFormat === 'landscape' ? 'bg-blue-600' : 'text-gray-400'}
              >
                16:9
              </Button>
              <Button 
                onClick={() => setExportFormat('vertical')}
                variant={exportFormat === 'vertical' ? 'default' : 'ghost'}
                size="sm"
                className={exportFormat === 'vertical' ? 'bg-blue-600' : 'text-gray-400'}
              >
                9:16
              </Button>
            </div>
            <Button 
              onClick={handleExportVideo} 
              disabled={isExporting}
              className="bg-blue-600 hover:bg-blue-700 text-sm md:text-base relative overflow-hidden"
            >
              {isExporting ? (
                <>
                  <span className="relative z-10">Processing {exportProgress}%...</span>
                  <div 
                    className="absolute inset-0 bg-blue-500 transition-all duration-100" 
                    style={{ width: `${exportProgress}%` }}
                  />
                </>
              ) : (
                <>📤 Share Video</>
              )}
            </Button>
            </>}
            <Button onClick={() => window.location.href = '/history'} variant="outline" className="!border-2 !border-purple-400 !text-purple-400 hover:bg-purple-400/10 text-sm md:text-base">
              📊 History
            </Button>
          </div>
          <div className="text-right">
            <h1 className="text-2xl md:text-3xl font-bold">Motion Replay: {motionName}</h1>
            {selectedReps > 1 && (
              <div className="mt-2 flex items-center justify-end gap-3">
                <span className="text-lg font-semibold text-blue-400">
                  Rep {currentRep} of {selectedReps}
                </span>
                <div className="flex gap-1">
                  {Array.from({ length: selectedReps }, (_, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        // Jump to specific rep
                        setCurrentRep(i + 1);
                        setCurrentFrameIndex(0);
                        setIsPlaying(true);
                      }}
                      className={`w-3 h-3 rounded-full transition-all cursor-pointer hover:scale-125 ${
                        i + 1 < currentRep
                          ? 'bg-green-500 hover:bg-green-400' // Completed
                          : i + 1 === currentRep
                          ? 'bg-blue-500 animate-pulse' // Current
                          : 'bg-gray-600 hover:bg-gray-500' // Upcoming
                      }`}
                      title={`Jump to Rep ${i + 1}`}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        {referenceOnly && <p className="mb-4 text-cyan-300" role="note">Professional reference motion. Record your movement to see your analysis.</p>}
        {rawMocap && !referenceOnly && <p className="mb-4 text-sm text-gray-400">Professional reference motion.</p>}
        
        {/* Save Confirmation Modal */}
        {showSaveConfirmation && (
          <div className="fixed top-20 right-6 bg-green-600 text-white rounded-lg shadow-2xl p-6 max-w-md z-50 animate-in slide-in-from-right">
            <div className="flex items-start gap-4">
              <div className="text-4xl">✅</div>
              <div className="flex-1">
                <h3 className="text-xl font-bold mb-2">Session Saved!</h3>
                <p className="text-green-100 mb-4">
                  You now have {savedSessionCount} saved session{savedSessionCount !== 1 ? 's' : ''}.
                </p>
                <div className="flex gap-2">
                  <Button 
                    onClick={() => window.location.href = '/history'} 
                    className="bg-white text-green-600 hover:bg-green-50"
                  >
                    📊 View in History
                  </Button>
                  <Button 
                    onClick={() => setShowSaveConfirmation(false)} 
                    variant="outline"
                    className="border-white text-white hover:bg-green-700"
                  >
                    Continue Watching
                  </Button>
                </div>
              </div>
              <button 
                onClick={() => setShowSaveConfirmation(false)}
                className="text-white hover:text-green-200 text-2xl leading-none"
              >
                ×
              </button>
            </div>
          </div>
        )}
        
        
        {/* Side-by-Side Replay */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
          {/* User Motion */}
          <div className="bg-[#1a1f2e] rounded-lg p-4">
            <h2 className="text-xl font-bold mb-2 text-green-400">{referenceOnly ? 'Record Your Movement' : 'Your Motion'}</h2>
            <div className="relative bg-black rounded-lg overflow-hidden" style={{ aspectRatio: '4/3' }}>
              {referenceOnly && <p className="absolute inset-0 flex items-center justify-center text-gray-400">Your recording will appear here.</p>}
              {videoUrl ? (
                <video
                  ref={videoRef}
                  src={videoUrl}
                  className="absolute inset-0 w-full h-full object-contain"
                  muted
                  playsInline
                />
              ) : null}
              <canvas
                ref={userCanvasRef}
                width={640}
                height={480}
                className="absolute inset-0 w-full h-full object-contain"
              />
            </div>
          </div>
          
          {/* Professional Hologram */}
          <div className="bg-[#1a1f2e] rounded-lg p-4">
            <div className="flex flex-col gap-2 mb-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold text-pink-400">Professional Reference</h2>
                <Button 
                  onClick={() => setIsRightHanded(!isRightHanded)} 
                  disabled={!!rawMocap}
                  variant="outline" 
                  size="sm"
                  className="text-xs"
                >
                  {isRightHanded ? '🤜 Right-Handed' : '🤛 Left-Handed'}
                </Button>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-sm text-gray-400 whitespace-nowrap">View Angle:</span>
                <input
                  type="range"
                  min="-180"
                  max="180"
                  value={rotationAngle}
                  onChange={(e) => setRotationAngle(parseInt(e.target.value))}
                  className="flex-1 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer"
                />
                <span className="text-sm text-pink-400 font-mono w-12">{rotationAngle}°</span>
              </div>
              <div className="flex gap-2">
                <Button onClick={() => setRotationAngle(0)} variant="outline" size="sm" className="text-xs">Front</Button>
                <Button onClick={() => setRotationAngle(90)} variant="outline" size="sm" className="text-xs">Side</Button>
                <Button onClick={() => setRotationAngle(180)} variant="outline" size="sm" className="text-xs">Back</Button>
                <Button onClick={() => setRotationAngle(-90)} variant="outline" size="sm" className="text-xs">Other Side</Button>
              </div>
            </div>
            <div className="relative bg-black rounded-lg overflow-hidden" style={{ aspectRatio: '4/3' }}>
              <ProductionHologram
                key={hologramAttempt}
                motionName={motionName}
                landmarks={proFrame?.landmarks || []}
                rotationAngle={rotationAngle}
                isRightHanded={isRightHanded}
                motionType={detectMotionType(motionName)}
                isPlaying={isPlaying}
                playbackProgress={currentRepFrames.length > 1 ? currentFrameIndex / (currentRepFrames.length - 1) : 0}
                repDuration={currentRepFrames.length > 0 ? currentRepFrames.length / 30 : 3.0}
                metrics={proFrame?.metrics}
                onRotationChange={(angle) => setRotationAngle(angle)}
                onLoadComplete={() => {
                  if (activeHologramAttempt.current !== hologramAttempt) return;
                  setHologramFailed(false);
                  setIsHologramLoaded(true);
                  setIsPlaying(true); // Start playing once loaded
                }}
                onLoadError={() => {
                  if (activeHologramAttempt.current !== hologramAttempt) return;
                  setIsHologramLoaded(false);
                  setIsPlaying(false);
                  setHologramFailed(true);
                }}
              />
              {hologramFailed ? (
                <div role="alert" className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/90 p-4 text-center">
                  <p>Professional reference motion could not be loaded. Please try again.</p>
                  <Button onClick={() => {
                    activeHologramAttempt.current = null;
                    setIsHologramLoaded(false);
                    setHologramFailed(false);
                    setIsPlaying(false);
                    setHologramAttempt(value => value + 1);
                  }}>Retry</Button>
                </div>
              ) : !isHologramLoaded && (
                <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm">
                  <div className="w-12 h-12 border-4 border-cyan-500/30 border-t-cyan-400 rounded-full animate-spin mb-4"></div>
                  <div role="status" className="text-cyan-400 text-sm animate-pulse">Loading reference motion…</div>
                </div>
              )}
            </div>
          </div>
        </div>
        
        {/* Playback Controls */}
        <div className="bg-[#1a1f2e] rounded-lg p-6 mb-6">
          <div className="flex items-center justify-center gap-4 mb-4">
            <Button onClick={skipBackward} variant="outline" size="lg">
              ⏮ -1s
            </Button>
            <Button onClick={togglePlayPause} size="lg" className="w-32">
              {isPlaying ? '⏸ Pause' : '▶ Play'}
            </Button>
            <Button onClick={skipForward} variant="outline" size="lg">
              +1s ⏭
            </Button>
          </div>
          
          {/* Scrubber (Relative to Current Rep) */}
          <div className="flex items-center gap-4 mb-4">
            <span className="text-sm">{(currentFrameIndex / 30).toFixed(1)}s</span>
            <input
              type="range"
              min="0"
              max={currentRepFrames.length - 1}
              value={currentFrameIndex}
              onChange={handleScrub}
              className="flex-1 h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer"
              style={{
                background: `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${(currentFrameIndex / (currentRepFrames.length - 1)) * 100}%, #374151 ${(currentFrameIndex / (currentRepFrames.length - 1)) * 100}%, #374151 100%)`
              }}
            />
            <span className="text-sm">{(currentRepFrames.length / 30).toFixed(1)}s</span>
          </div>

          {/* Global Session Timeline Editor */}
          <div className="bg-gray-800/50 rounded-lg p-4 mb-4 border border-gray-700">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-blue-400 flex items-center gap-2">
                <span>✂️</span> Global Session Editor (Rep {currentRep})
              </h3>
              <span className="text-xs text-gray-400">Drag handles to adjust this rep's range within the full session</span>
            </div>
            
            <div className="flex items-center gap-4">
              <div className="flex flex-col items-center gap-1 w-16">
                <span className="text-xs text-gray-400">Start</span>
                <span className="text-xs font-mono text-green-400">{((manualBoundaries[currentRep]?.start ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.startFrame ?? 0)) / 30).toFixed(2)}s</span>
              </div>
              
              <div className="relative flex-1 h-12">
                {/* Full Session Track */}
                <div className="absolute top-1/2 left-0 right-0 h-2 bg-gray-700 rounded-full -translate-y-1/2 overflow-hidden">
                  {/* Visual markers for other reps could go here */}
                </div>
                
                {/* Selected Range Highlight */}
                <div 
                  className="absolute top-1/2 h-2 bg-blue-500/50 rounded-full -translate-y-1/2 pointer-events-none"
                  style={{
                    left: `${((manualBoundaries[currentRep]?.start ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.startFrame ?? 0)) / (recordedFrames.length - 1)) * 100}%`,
                    right: `${100 - ((manualBoundaries[currentRep]?.end ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.endFrame ?? recordedFrames.length - 1)) / (recordedFrames.length - 1)) * 100}%`
                  }}
                ></div>
                
                {/* Start Handle (Green) */}
                <input
                  type="range"
                  min="0"
                  max={recordedFrames.length - 1}
                  value={manualBoundaries[currentRep]?.start ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.startFrame ?? 0)}
                  onChange={(e) => {
                    const newStart = parseInt(e.target.value);
                    const currentEnd = manualBoundaries[currentRep]?.end ?? 
                                      (repBoundaries.find((b: any) => b.repNumber === currentRep)?.endFrame) ?? 
                                      (recordedFrames.length - 1);
                    
                    if (newStart < currentEnd) {
                      setManualBoundaries(prev => ({
                        ...prev,
                        [currentRep]: { start: newStart, end: currentEnd }
                      }));
                    }
                  }}
                  className="absolute top-0 w-full h-full opacity-0 cursor-ew-resize z-30"
                  style={{
                    pointerEvents: 'none',
                    WebkitAppearance: 'none',
                    background: 'transparent'
                  }}
                />
                {/* Custom Thumb for Start - Positioned by JS, but input handles events via pseudo-element hacks or just rely on the input being on top */}
                {/* ACTUALLY, let's use a simpler approach: 
                    Two inputs, but give the Start input a higher z-index when hovering near the start handle?
                    No, the best way is to use pointer-events-auto on the thumb only.
                    We already tried that. Let's try making the inputs half-height?
                    
                    NEW APPROACH: Top half is Start, Bottom half is End.
                */}
                
                {/* Start Input - Top Half */}
                <input
                  type="range"
                  min="0"
                  max={recordedFrames.length - 1}
                  value={manualBoundaries[currentRep]?.start ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.startFrame ?? 0)}
                  onChange={(e) => {
                    const newStart = parseInt(e.target.value);
                    const currentEnd = manualBoundaries[currentRep]?.end ?? 
                                      (repBoundaries.find((b: any) => b.repNumber === currentRep)?.endFrame) ?? 
                                      (recordedFrames.length - 1);
                    if (newStart < currentEnd) {
                      setManualBoundaries(prev => ({ ...prev, [currentRep]: { start: newStart, end: currentEnd } }));
                    }
                  }}
                  className="absolute top-0 w-full h-1/2 opacity-0 cursor-ew-resize z-30"
                />
                
                {/* End Input - Bottom Half */}
                <input
                  type="range"
                  min="0"
                  max={recordedFrames.length - 1}
                  value={manualBoundaries[currentRep]?.end ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.endFrame ?? recordedFrames.length - 1)}
                  onChange={(e) => {
                    const newEnd = parseInt(e.target.value);
                    const currentStart = manualBoundaries[currentRep]?.start ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.startFrame ?? 0);
                    if (newEnd > currentStart) {
                      setManualBoundaries(prev => ({ ...prev, [currentRep]: { start: currentStart, end: newEnd } }));
                    }
                  }}
                  className="absolute bottom-0 w-full h-1/2 opacity-0 cursor-ew-resize z-30"
                />

                {/* Visual Handles (Non-interactive) */}
                <div 
                  className="absolute top-0 h-full w-0.5 bg-green-500 z-10 pointer-events-none"
                  style={{ left: `${((manualBoundaries[currentRep]?.start ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.startFrame ?? 0)) / (recordedFrames.length - 1)) * 100}%` }}
                >
                   <div className="absolute top-0 -translate-x-1/2 -translate-y-1/2 bg-green-500 text-black text-[8px] font-bold px-1 rounded border border-white">S</div>
                </div>
                
                <div 
                  className="absolute top-0 h-full w-0.5 bg-red-500 z-10 pointer-events-none"
                  style={{ left: `${((manualBoundaries[currentRep]?.end ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.endFrame ?? recordedFrames.length - 1)) / (recordedFrames.length - 1)) * 100}%` }}
                >
                   <div className="absolute bottom-0 -translate-x-1/2 translate-y-1/2 bg-red-500 text-white text-[8px] font-bold px-1 rounded border border-white">E</div>
                </div>
              </div>
              
              <div className="flex flex-col items-center gap-1 w-16">
                <span className="text-xs text-gray-400">End</span>
                <span className="text-xs font-mono text-red-400">{((manualBoundaries[currentRep]?.end ?? (repBoundaries.find((b: any) => b.repNumber === currentRep)?.endFrame ?? recordedFrames.length - 1)) / 30).toFixed(2)}s</span>
              </div>
            </div>
            <div className="mt-2 text-center">
               <span className="text-xs text-gray-500">Total Session Length: {(recordedFrames.length / 30).toFixed(1)}s</span>
            </div>
          </div>
          
          {/* Playback Speed Control */}
          <div className="flex items-center justify-center gap-4 mb-6">
            <span className="text-sm text-gray-400">Speed:</span>
            <div className="flex gap-2">
              <Button 
                onClick={() => setPlaybackSpeed(0.25)} 
                variant={playbackSpeed === 0.25 ? "default" : "outline"} 
                size="sm"
              >
                0.25x
              </Button>
              <Button 
                onClick={() => setPlaybackSpeed(0.5)} 
                variant={playbackSpeed === 0.5 ? "default" : "outline"} 
                size="sm"
              >
                0.5x
              </Button>
              <Button 
                onClick={() => setPlaybackSpeed(0.75)} 
                variant={playbackSpeed === 0.75 ? "default" : "outline"} 
                size="sm"
              >
                0.75x
              </Button>
              <Button 
                onClick={() => setPlaybackSpeed(1)} 
                variant={playbackSpeed === 1 ? "default" : "outline"} 
                size="sm"
              >
                1x
              </Button>
            </div>
          </div>
        </div>
        
        {/* Real-Time Metrics */}
        {!referenceOnly && currentMetrics && professionalFrames[currentFrameIndex] && (
          <div className="bg-[#1a1f2e] rounded-lg p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-bold">Real-Time Metrics (Frame {currentFrameIndex + 1}/{recordedFrames.length})</h2>
              <div className="bg-purple-900/50 px-4 py-2 rounded-lg border border-purple-500 max-w-2xl">
                <span className="text-purple-300 font-semibold">{phaseInstruction}</span>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <MetricCard
                title="Hip Rotation"
                yours={currentMetrics.hipRotation}
                pro={professionalFrames[currentFrameIndex].metrics.hipRotation}
                unit="°"
                yoursFormatted={currentVisibility?.hipRotation ? formatRotationWithSide(currentMetrics.hipRotation, "Hip", isRightHanded) : "Not Visible"}
                proFormatted={formatRotationWithSide(professionalFrames[currentFrameIndex].metrics.hipRotation, "Hip", isRightHanded)}
              />
              <MetricCard
                title="Shoulder Rotation"
                yours={currentMetrics.shoulderRotation}
                pro={professionalFrames[currentFrameIndex].metrics.shoulderRotation}
                unit="°"
                yoursFormatted={currentVisibility?.shoulderRotation ? formatRotationWithSide(currentMetrics.shoulderRotation, "Shoulder", isRightHanded) : "Not Visible"}
                proFormatted={formatRotationWithSide(professionalFrames[currentFrameIndex].metrics.shoulderRotation, "Shoulder", isRightHanded)}
              />
              <MetricCard
                title="Throwing Arm Elbow"
                yours={isRightHanded ? currentMetrics.rightElbowAngle : currentMetrics.leftElbowAngle}
                pro={professionalFrames[currentFrameIndex].metrics.rightElbowAngle}
                unit="°"
                yoursFormatted={(isRightHanded ? currentVisibility?.rightElbow : currentVisibility?.leftElbow) ? undefined : "Not Visible"}
              />
              <MetricCard
                title="Non-Throwing Arm Elbow"
                yours={isRightHanded ? currentMetrics.leftElbowAngle : currentMetrics.rightElbowAngle}
                pro={professionalFrames[currentFrameIndex].metrics.leftElbowAngle}
                unit="°"
                yoursFormatted={(isRightHanded ? currentVisibility?.leftElbow : currentVisibility?.rightElbow) ? undefined : "Not Visible"}
              />
              <MetricCard
                title="Lead Leg Knee"
                yours={isRightHanded ? currentMetrics.leftKneeFlexion : currentMetrics.rightKneeFlexion}
                pro={professionalFrames[currentFrameIndex].metrics.leftKneeFlexion}
                unit="°"
                yoursFormatted={(isRightHanded ? currentVisibility?.leftKnee : currentVisibility?.rightKnee) ? undefined : "Not Visible"}
              />
              <MetricCard
                title="Back Leg Knee"
                yours={isRightHanded ? currentMetrics.rightKneeFlexion : currentMetrics.leftKneeFlexion}
                pro={professionalFrames[currentFrameIndex].metrics.rightKneeFlexion}
                unit="°"
                yoursFormatted={(isRightHanded ? currentVisibility?.rightKnee : currentVisibility?.leftKnee) ? undefined : "Not Visible"}
              />
              <MetricCard
                title="Spine Angle"
                yours={currentMetrics.spineAngle}
                pro={professionalFrames[currentFrameIndex].metrics.spineAngle}
                unit="°"
                yoursFormatted={currentVisibility?.spineAngle ? formatSpineAngle(currentMetrics.spineAngle) : "Not Visible"}
                proFormatted={formatSpineAngle(professionalFrames[currentFrameIndex].metrics.spineAngle)}
              />

              <MetricCard
                title="Weight Distribution"
                yours={currentMetrics.weightTransfer}
                pro={professionalFrames[currentFrameIndex].metrics.weightTransfer}
                unit="%"
                yoursFormatted={currentVisibility?.weightTransfer ? formatWeightDistribution(currentMetrics.weightTransfer) : "Not Visible"}
                proFormatted={formatWeightDistribution(professionalFrames[currentFrameIndex].metrics.weightTransfer)}
              />
            </div>
          </div>
        )}
        
        {/* Detailed Analysis - Shows after replay */}
        {detailedAnalysis && !isPlaying && (
          <div className="max-w-7xl mx-auto mt-8 space-y-6">
            {/* Overall Score */}
            <div className="bg-[#1a1f2e] rounded-lg p-6">
              <h2 className="text-3xl font-bold mb-4">Overall Performance</h2>
              <div className="text-6xl font-bold mb-6">{detailedAnalysis.overallScore}/100</div>
              <div className="bg-yellow-900/30 border border-yellow-600/50 rounded-lg p-4">
                <h3 className="text-yellow-400 font-bold mb-2">Priority Focus:</h3>
                <p className="text-yellow-200">{detailedAnalysis.priorityFocus}</p>
              </div>
            </div>
            
            {/* Your Strengths */}
            <div className="bg-green-900/20 border border-green-600/50 rounded-lg p-6">
              <h2 className="text-2xl font-bold text-green-400 mb-6">Your Strengths</h2>
              <div className="space-y-4">
                {detailedAnalysis.strengths.map((strength: any, idx: number) => (
                  <div key={idx}>
                    <div className="flex justify-between items-center mb-2">
                      <h3 className="text-xl font-semibold text-green-300">{strength.title} ({strength.score}/100)</h3>
                    </div>
                    <p className="text-gray-300">{strength.description}</p>
                  </div>
                ))}
              </div>
            </div>
            
            {/* Improvement Recommendations */}
            <div className="bg-yellow-900/20 border border-yellow-600/50 rounded-lg p-6">
              <h2 className="text-2xl font-bold text-yellow-400 mb-6">Improvement Recommendations</h2>
              <div className="space-y-6">
                {detailedAnalysis.improvements.map((improvement: any, idx: number) => (
                  <div key={idx} className="border-l-4 border-yellow-600 pl-4">
                    <div className="flex justify-between items-center mb-2">
                      <h3 className="text-xl font-semibold text-yellow-300">{improvement.title}</h3>
                      <span className="bg-yellow-900/50 px-3 py-1 rounded text-sm">{improvement.scoreRange}</span>
                    </div>
                    <p className="text-gray-300 mb-2">{improvement.description}</p>
                    <div className="flex items-center gap-2 text-yellow-200">
                      <span>💡</span>
                      <span className="font-semibold">Drill:</span>
                      <span>{improvement.drill}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            
            {/* Power Generation */}
            <div className="bg-[#1a1f2e] rounded-lg p-6">
              <h2 className="text-2xl font-bold text-orange-400 mb-4">Power Generation</h2>
              <div className="space-y-3">
                <div className="flex items-baseline gap-4">
                  <span className="text-4xl font-bold text-orange-300">{detailedAnalysis.powerGeneration.score}/100</span>
                </div>
                <p className="text-gray-300">Peak Velocity: {detailedAnalysis.powerGeneration.peakVelocity}</p>
                <p className="text-gray-300">Force Transfer: {detailedAnalysis.powerGeneration.forceTransfer}</p>
                <p className="text-orange-200 mt-3">{detailedAnalysis.powerGeneration.recommendation}</p>
              </div>
            </div>
            
            {/* Movement Timing */}
            <div className="bg-[#1a1f2e] rounded-lg p-6">
              <h2 className="text-2xl font-bold text-purple-400 mb-4">Movement Timing & Sequencing</h2>
              <div className="space-y-3">
                <div className="flex items-baseline gap-4">
                  <span className="text-4xl font-bold text-purple-300">{detailedAnalysis.movementTiming.score}/100</span>
                </div>
                <p className="text-gray-300">Kinetic Chain: {detailedAnalysis.movementTiming.sequenceOrder}</p>
                <p className="text-gray-300">Phase Data: {detailedAnalysis.movementTiming.phaseDurations}</p>
                <p className="text-purple-200 mt-3">{detailedAnalysis.movementTiming.recommendation}</p>
              </div>
            </div>
          </div>
        )}
        
        {/* Rep Summary Modal */}
        {/* Export Result Dialog */}
        {exportResult && (
          <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
            <div className="bg-[#1a1f2e] rounded-2xl p-8 max-w-md w-full border border-blue-500/30 shadow-2xl">
              <h2 className="text-2xl font-bold text-center mb-2">Video Ready! 🎬</h2>
              <p className="text-gray-400 text-center mb-6">Your session analysis has been exported.</p>
              
              <div className="flex flex-col gap-3">
                <Button 
                  onClick={shareVideo}
                  className="w-full bg-blue-600 hover:bg-blue-700 py-6 text-lg"
                >
                  📤 Share Video
                </Button>
                
                <Button 
                  onClick={() => {
                    if (exportResult) {
                      downloadVideo(exportResult.blob, exportResult.filename);
                    }
                  }}
                  variant="outline"
                  className="w-full py-6 text-lg"
                >
                  ⬇️ Download File
                </Button>

                <Button 
                  onClick={async () => {
                    if (referenceOnly || !hasValidPoseFrames(recordedFrames)) return;
                    if (!cloudStorage.isAuthenticated) {
                      alert('Please sign in to save videos to the cloud.');
                      return;
                    }
                    if (exportResult) {
                      try {
                        // We need a session ID - save the session first if not already saved
                        const result = await cloudStorage.saveSession({
                          motionName,
                          duration: (recordedFrames.length / 30).toFixed(1),
                          frameCount: recordedFrames.length,
                          detailedAnalysis,
                        });
                        if (result.cloud && result.id) {
                          await cloudStorage.uploadVideo(Number(result.id), exportResult.blob);
                          alert('Video saved to cloud! ☁️');
                        }
                      } catch (err) {
                        console.error('Cloud upload failed:', err);
                        alert('Failed to upload to cloud. Try downloading instead.');
                      }
                    }
                  }}
                  variant="secondary"
                  className="w-full py-4 text-md bg-slate-800 hover:bg-slate-700"
                >
                  ☁️ Save to Cloud
                </Button>
                
                <Button 
                  onClick={() => setExportResult(null)}
                  variant="ghost"
                  className="w-full mt-2"
                >
                  Close
                </Button>
              </div>
            </div>
          </div>
        )}

        {showRepSummary && selectedReps > 1 && repScores.length > 0 && (
          <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
            <div className="bg-[#1a1f2e] rounded-2xl p-8 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
              <h2 className="text-3xl font-bold text-center mb-6">Session Complete! 🎉</h2>
              
              {/* Overall Stats */}
              <div className="grid grid-cols-3 gap-4 mb-8">
                <div className="bg-blue-900/30 rounded-lg p-4 text-center">
                  <div className="text-3xl font-bold text-blue-400">
                    {Math.round(repScores.reduce((sum, r) => sum + r.score, 0) / repScores.length)}
                  </div>
                  <div className="text-sm text-gray-400">Average Score</div>
                </div>
                <div className="bg-green-900/30 rounded-lg p-4 text-center">
                  <div className="text-3xl font-bold text-green-400">
                    {Math.max(...repScores.map(r => r.score))}
                  </div>
                  <div className="text-sm text-gray-400">Best Rep</div>
                </div>
                <div className="bg-purple-900/30 rounded-lg p-4 text-center">
                  <div className="text-3xl font-bold text-purple-400">
                    {repScores.length}
                  </div>
                  <div className="text-sm text-gray-400">Reps Completed</div>
                </div>
              </div>
              
              {/* Individual Rep Scores */}
              <h3 className="text-xl font-semibold mb-4">Rep Breakdown</h3>
              <div className="space-y-3 mb-8">
                {repScores.map((rep, idx) => {
                  const isBest = rep.score === Math.max(...repScores.map(r => r.score));
                  return (
                    <div 
                      key={idx} 
                      className={`flex items-center justify-between p-4 rounded-lg ${
                        isBest ? 'bg-green-900/30 border border-green-500' : 'bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-lg font-semibold">Rep {rep.repNumber}</span>
                        {isBest && <span className="text-yellow-400">⭐ Best</span>}
                      </div>
                      <div className="flex items-center gap-4">
                        <div className="text-right text-sm text-gray-400">
                          <div>Hip: {Math.round(rep.peakMetrics.hipRotation)}°</div>
                          <div>Elbow: {Math.round(rep.peakMetrics.rightElbowAngle)}°</div>
                        </div>
                        <div className={`text-2xl font-bold ${
                          rep.score >= 80 ? 'text-green-400' :
                          rep.score >= 60 ? 'text-yellow-400' : 'text-red-400'
                        }`}>
                          {rep.score}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              
              {/* Trend Indicator */}
              {repScores.length >= 2 && (
                <div className="bg-slate-800 rounded-lg p-4 mb-6">
                  <div className="flex items-center justify-between">
                    <span className="text-gray-400">Trend:</span>
                    {repScores[repScores.length - 1].score > repScores[0].score ? (
                      <span className="text-green-400 font-semibold">↗ Improving (+{repScores[repScores.length - 1].score - repScores[0].score} from first rep)</span>
                    ) : repScores[repScores.length - 1].score < repScores[0].score ? (
                      <span className="text-red-400 font-semibold">↘ Declining ({repScores[repScores.length - 1].score - repScores[0].score} from first rep)</span>
                    ) : (
                      <span className="text-gray-400 font-semibold">→ Consistent</span>
                    )}
                  </div>
                </div>
              )}
              
              {/* Action Buttons */}
              <div className="flex gap-4">
                <Button 
                  onClick={() => {
                    setShowRepSummary(false);
                    setCurrentRep(1);
                    setRepScores([]);
                    setCurrentFrameIndex(0);
                    setIsPlaying(true);
                    currentRepPeaks.current = {
                      hipRotation: 0,
                      shoulderRotation: 0,
                      rightElbowAngle: 0,
                      leftElbowAngle: 0,
                      rightKneeFlexion: 0,
                      leftKneeFlexion: 0,
                      spineAngle: 0,
                      weightTransfer: 0
                    };
                  }}
                  className="flex-1 bg-blue-600 hover:bg-blue-700"
                >
                  🔄 Replay Session
                </Button>
                <Button 
                  onClick={handleSaveSession}
                  className="flex-1 bg-green-600 hover:bg-green-700"
                >
                  💾 Save Session
                </Button>
                <Button 
                  onClick={onBack}
                  variant="outline"
                  className="flex-1"
                >
                  ← Back
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MetricCard({ title, yours, pro, unit, yoursFormatted, proFormatted }: { 
  title: string; 
  yours: number; 
  pro: number; 
  unit: string;
  yoursFormatted?: string;
  proFormatted?: string;
}) {
  const difference = Math.abs(yours - pro);
  
  // Determine color based on difference from professional range
  // Green: within 10° or 10%, Yellow: within 20° or 20%, Red: beyond 20° or 20%
  let colorClass = 'text-red-400';
  let borderColorClass = 'border-red-500';
  let bgColorClass = 'bg-red-900/20';
  let statusText = 'Needs Improvement';
  
  if (yoursFormatted === "Not Visible") {
    // Not visible - use gray
    colorClass = 'text-gray-400';
    borderColorClass = 'border-gray-600';
    bgColorClass = 'bg-gray-800';
    statusText = 'Not Visible';
  } else if (difference <= 10) {
    // Within 10° or 10% - green (within pro range)
    colorClass = 'text-green-400';
    borderColorClass = 'border-green-500';
    bgColorClass = 'bg-green-900/20';
    statusText = 'Within Pro Range';
  } else if (difference <= 20) {
    // Within 20° or 20% - yellow (close)
    colorClass = 'text-yellow-400';
    borderColorClass = 'border-yellow-500';
    bgColorClass = 'bg-yellow-900/20';
    statusText = 'Close';
  }
  
  return (
    <div className={`rounded-lg p-4 border-2 ${borderColorClass} ${bgColorClass}`}>
      <h3 className="text-sm font-semibold mb-2 text-gray-400">{title}</h3>
      <div className="flex items-baseline gap-2">
        <span className={`text-2xl font-bold ${colorClass}`}>
          {yoursFormatted || `${Math.round(yours)}${unit}`}
        </span>
        <span className="text-sm text-gray-500">vs</span>
        <span className="text-lg text-pink-400">
          {proFormatted || `${Math.round(pro)}${unit}`}
        </span>
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span className="text-xs text-gray-500">
          Diff: {Math.round(difference)}{unit}
        </span>
        <span className={`text-xs font-semibold ${colorClass}`}>
          {statusText}
        </span>
      </div>
    </div>
  );
}
