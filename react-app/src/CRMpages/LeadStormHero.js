import React, { useState, useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import "./LeadStormHero.css";
import ClubhouseParty from "../components/HOANewPicture.png";
const Gelu = "https://res.cloudinary.com/drna15e8q/image/upload/v1796094056/gelu_uvh8tg.png";
const videoBase = "https://res.cloudinary.com/drna15e8q/video/upload/";
const videoId = "image-to-video/i2v_c1ea6288810b4eccbd47b1209ccbd300";
const features = [
    ["phone", "Resident app", "Discover events, RSVP, connect with neighbors and request local services."],
    ["board", "Board portal", "Onboard residents, manage events, publish announcements and coordinate communications."],
    ["web", "Community websites", "Give your neighborhood its own branded digital home."],
    ["calendar", "Neighborhood events", "Bring neighbors together through food trucks, game nights and shared traditions."],
    ["store", "Local vendors", "Connect residents with participating service providers and community sponsors."],
];
const paths = {
    phone: <><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></>,
    board: <><rect x="4" y="4" width="16" height="17" rx="2"/><path d="M9 4V2h6v2M8 10h8M8 14h8M8 18h5"/></>,
    web: <><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20M6 6.5h.01M9 6.5h.01"/></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 2v6M17 2v6M3 10h18M8 14h3M14 14h2M8 17h3"/></>,
    store: <><path d="M3 10l2-7h14l2 7M3 10v2a3 3 0 006 0 3 3 0 006 0 3 3 0 006 0v-2H3M5 15v6h14v-6M10 21v-5h4v5"/></>,
};
function FeatureIcon({name}) { return <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>; }
export default function LeadStormHero() {
    const reduceMotion = useReducedMotion();
    const [playing, setPlaying] = useState(false);
    const [videoFailed, setVideoFailed] = useState(false);
    const video = useRef(null);
    useEffect(() => {
        if (reduceMotion && video.current) video.current.pause();
    }, [reduceMotion]);
    const toggleVideo = async () => {
        if (!video.current) return;
        if (!video.current.paused) video.current.pause();
        else { try { await video.current.play(); } catch { setVideoFailed(true); } }
    };
    return (
        <section className="cl-community" aria-label="Clubhouse Links community engagement">
            <div className="cl-hero">
                <div className="cl-hero-photo" style={{backgroundImage: `url(${Gelu}), url(${ClubhouseParty})`}} />
                <div className="cl-hero-shade" />
                <div className="cl-hero-inner">
                    <motion.div className="cl-hero-copy" initial={reduceMotion ? false : {opacity:0,y:18}} animate={{opacity:1,y:0}} transition={{duration:.6}}>
                        <div className="cl-kicker">NEIGHBORHOOD COMMUNITY PLATFORM</div>
                        <h1>Bringing neighborhoods <span>to life.</span></h1>
                        <p>Bring neighbors together, empower community leaders, and connect local businesses through technology and shared experiences.</p>
                        <div className="cl-actions">
                            <a className="cl-primary" href="#community-platform">Explore the platform <span aria-hidden="true">→</span></a>
                            <a className="cl-secondary" href="mailto:support@clubhouselinks.com?subject=Clubhouse%20Links%20Community%20Demo">Request a demo</a>
                        </div>
                    </motion.div>
                    <div className="cl-video-card">
                        <div className="cl-video-frame">
                            {!videoFailed ? <video ref={video} src={`${videoBase}f_mp4,q_auto/${videoId}.mp4`} poster={`${videoBase}so_0,f_jpg,q_auto/${videoId}.jpg`} autoPlay={!reduceMotion} muted loop playsInline preload="metadata" onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onError={()=>setVideoFailed(true)} aria-label="Illustrative neighborhood wine and game night"/> : <iframe title="Neighborhood wine and game night" src="https://player.cloudinary.com/embed/?cloud_name=drna15e8q&public_id=image-to-video%2Fi2v_c1ea6288810b4eccbd47b1209ccbd300" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowFullScreen />}
                            {!videoFailed && <button className="cl-video-control" onClick={toggleVideo} aria-label={playing ? "Pause wine night video" : "Play wine night video"}>{playing ? "Ⅱ" : "▶"}</button>}
                        </div>
                        <div className="cl-video-caption"><span>COMMUNITY EXPERIENCES</span><strong>Wine & game night</strong><small>Make the clubhouse a place to connect.</small></div>
                    </div>
                </div>
                <div className="cl-values"><span>Neighborhood events</span><span>Resident connections</span><span>Local partnerships</span></div>
            </div>
            <div className="cl-platform" id="community-platform">
                <div className="cl-kicker">ONE CONNECTED COMMUNITY</div>
                <h2>Everything your neighborhood needs.</h2>
                <div className="cl-feature-grid">{features.map(([icon,title,description])=><article className="cl-feature" key={title}><FeatureIcon name={icon}/><h3>{title}</h3><p>{description}</p></article>)}</div>
                <div className="cl-experience">
                    <img src={ClubhouseParty} alt="Illustrative community clubhouse gathering" loading="lazy"/>
                    <div><div className="cl-kicker">MORE THAN AN APP</div><h2>Make memories close to home.</h2><p>From Gelü Italian Ice and food truck nights to clubhouse socials and neighborhood celebrations, give residents more reasons to get together. Connect with local food and service vendors, including businesses such as Rockstar Hibachi, as potential event partners.</p><a className="cl-secondary" href="/MarinaVistaEstatesHoa/">Explore Marina Vista Estates →</a></div>
                </div>
            </div>
        </section>
    );
}
