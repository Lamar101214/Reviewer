const bcrypt = require('bcryptjs');
const config = require('../config/env');

function createSeedData() {
  const adminId = 'usr-admin-doom';
  const now = new Date().toISOString();

  return {
    users: [
      {
        id: adminId,
        username: config.ADMIN_USERNAME,
        displayName: 'Doom Admin',
        passwordHash: bcrypt.hashSync(config.ADMIN_PASSWORD, 10),
        role: 'admin',
        status: 'approved', // 'approved' | 'pending' | 'suspended'
        createdAt: now
      }
    ],
    reviewers: [
      {
        id: 'rev-it1814-doom-vault',
        title: 'IT1814 1st Term, SY 2025-2026 Final Examination (Sample)',
        subject: 'IT1814 - Application Development',
        ownerId: adminId,
        ownerUsername: 'Doom Admin',
        isDistributed: true,
        distributionPasswordHash: bcrypt.hashSync('DOOM3B', 10),
        createdAt: now,
        updatedAt: now,
        questions: [
          {
            number: 1,
            question: "This behavioral design pattern suggests that when an object changes state, all of its dependents are notified automatically.",
            options: { A: "Iterator Pattern", B: "Observer Pattern", C: "Strategy Pattern", D: "Proxy Pattern" },
            answer: "B"
          },
          {
            number: 2,
            question: "In this phase, the developers start writing and compiling classes and methods.",
            options: { A: "Requirements Analysis and Specification", B: "System and Software Design", C: "Intermediate Design", D: "Implementation Design" },
            answer: "D"
          },
          {
            number: 3,
            question: "This Fagan inspection activity gives tasks to the author to correct the identified defects during inspection meeting.",
            options: { A: "Preparation", B: "Process Improvement", C: "Planning", D: "Rework" },
            answer: "D"
          },
          {
            number: 4,
            question: "This low-fidelity prototyping technique is used to create prototypes using papers.",
            options: { A: "Wireframing", B: "Storyboarding", C: "Rapid Prototyping", D: "Paper-Based Prototyping" },
            answer: "D"
          },
          {
            number: 5,
            question: "These are technologies with the potential to exert a considerable impact on a wide variety of settings.",
            options: { A: "Internet of Things (IoT)", B: "The Fourth Industrial Revolution", C: "Emerging Technologies", D: "Artificial Intelligence" },
            answer: "C"
          },
          {
            number: 6,
            question: "This phase partitions the requirements into hardware or software systems and builds the overall system architecture.",
            options: { A: "Requirements Analysis and Specification", B: "System and Software Design", C: "Intermediate Design", D: "Implementation Design" },
            answer: "B"
          },
          {
            number: 7,
            question: "When applying changes to the software, unexpected parts of the software break. Which characteristic of poor software design is described?",
            options: { A: "Rigidity", B: "Fragility", C: "Immobility", D: "Variety" },
            answer: "B"
          },
          {
            number: 8,
            question: "This is a technology that overlays computer-generated image on a user's view of the real world.",
            options: { A: "Artificial Intelligence", B: "Quantum Computer", C: "Augmented Reality", D: "The Fourth Industrial Revolution" },
            answer: "C"
          },
          {
            number: 9,
            question: "Software is hard to change because every applied change will affect many parts of the software. Which characteristic of poor software design is described?",
            options: { A: "Rigidity", B: "Fragility", C: "Immobility", D: "Variety" },
            answer: "A"
          },
          {
            number: 10,
            question: "This is the degree to which a software product meets the specified requirements.",
            options: { A: "Software Quality Assurance", B: "Prototype", C: "Software Quality", D: "Software Artifact" },
            answer: "C"
          },
          {
            number: 11,
            question: "This area of technology is the simulation of human intelligence processes by machines.",
            options: { A: "Augmented Reality", B: "Artificial Intelligence", C: "Quantum Computer", D: "Data Science" },
            answer: "B"
          },
          {
            number: 12,
            question: "In this phase, the software system is broken into components and then classes are associated with each component.",
            options: { A: "Requirements Analysis and Specification", B: "System and Software Design", C: "Intermediate Design", D: "Implementation Design" },
            answer: "C"
          },
          {
            number: 13,
            question: "Which refers to the process of building a preliminary software application model that displays the functionality of the product under development?",
            options: { A: "Software Quality Assurance", B: "Software Prototyping", C: "Software Artifact", D: "Software Engineering" },
            answer: "B"
          },
          {
            number: 14,
            question: "This is a set of activities that defines and assesses the adequacy of software processes to ensure quality in software.",
            options: { A: "Software Quality Assurance", B: "Software Prototyping", C: "Software Quality", D: "Software Artifact" },
            answer: "A"
          },
          {
            number: 15,
            question: "The software modules are hard to reuse in another software because these cannot be extracted from the current software. Which characteristic of poor software design is described?",
            options: { A: "Rigidity", B: "Fragility", C: "Immobility", D: "Variety" },
            answer: "C"
          },
          {
            number: 16,
            question: "Which best describes system updates?",
            options: { A: "It eliminates the manual tasks of deploying software products.", B: "It manages the permission settings of users and groups.", C: "It includes regular patch management of latest software versions across applications.", D: "It analyzes the activities and interactions of the software users." },
            answer: "C"
          },
          {
            number: 17,
            question: "Which among the following steps of a test-driven development process comes first?",
            options: { A: "Write just enough code to compile the test successfully.", B: "Refactor the code as necessary, verifying with tests.", C: "Write a unit test that tests the functionality to satisfy a given requirement.", D: "Write just enough code to satisfy the test." },
            answer: "C"
          },
          {
            number: 18,
            question: "Which among the following steps of a test-driven development process comes last?",
            options: { A: "Write just enough code to compile the test successfully.", B: "Refactor the code as necessary, verifying with tests.", C: "Write a unit test that tests the functionality to satisfy a given requirement.", D: "Write just enough code to satisfy the test." },
            answer: "B"
          },
          {
            number: 19,
            question: "Which value of software products is at risk when the software development process is inefficient?",
            options: { A: "Quality of the software", B: "Cost of the software", C: "Bugs in software", D: "No bugs will be detected" },
            answer: "B"
          },
          {
            number: 20,
            question: "A high-level class named UserManager relies on the low-level class named EmailNotifier. This scenario violates which design principle?",
            options: { A: "Open-Closed Principle", B: "Liskov Substitution Principle", C: "Interface Segregation Principle", D: "Dependency Inversion Principle" },
            answer: "D"
          },
          {
            number: 21,
            question: "This document lists the detailed requirements that are used to model the software system.",
            options: { A: "Interview report", B: "Requirements checklist", C: "Requirements definition report", D: "User acceptance testing" },
            answer: "C"
          },
          {
            number: 22,
            question: "What do project teams use to analyze the software system currently used by an organization?",
            options: { A: "Joint Application Development (JAD) session", B: "Document Analysis", C: "Interview", D: "Questionnaire" },
            answer: "B"
          },
          {
            number: 23,
            question: "Which characteristic of a good requirement states that a requirement is an important function of the system?",
            options: { A: "Complete", B: "Feasible", C: "Singular", D: "Necessary" },
            answer: "D"
          },
          {
            number: 24,
            question: "These requirements specify the functional and non-functional requirements of a software system.",
            options: { A: "User requirements", B: "Operational requirements", C: "System requirements", D: "Performance requirements" },
            answer: "C"
          },
          {
            number: 25,
            question: "Which best describes black-box testing?",
            options: { A: "It verifies the internal logic and program statements of components or software.", B: "It derives tests from external descriptions of the software.", C: "It verifies that all of the modules and their interfaces work correctly together.", D: "It ensures that the performance of the system is within the bounds specified by the non-functional requirements." },
            answer: "B"
          },
          {
            number: 26,
            question: "A class named BankAccount is modified every time a new type of bank account is added. This scenario violates which design principle?",
            options: { A: "Single Responsibility Principle", B: "Open-Closed Principle", C: "Liskov Substitution Principle", D: "Dependency Inversion Principle" },
            answer: "B"
          },
          {
            number: 27,
            question: "A payroll application consists of an Employee class that consists of methods belonging to multiple actors. This scenario violates which design principle?",
            options: { A: "Single Responsibility Principle", B: "Open-Closed Principle", C: "Liskov Substitution Principle", D: "Interface Segregation Principle" },
            answer: "A"
          },
          {
            number: 28,
            question: "Which of the following best describes the monitoring feature of system deployment?",
            options: { A: "It eliminates the manual tasks of deploying software products.", B: "It manages the permission settings of users and groups.", C: "It includes regular patch management of latest software versions across applications.", D: "It analyzes the activities and interactions of the software users." },
            answer: "D"
          },
          {
            number: 29,
            question: "Which of the following is NOT a key reason for an organization to implement software quality assurance?",
            options: { A: "Limiting technical debt", B: "Certificate for the software", C: "Organization's reputation", D: "Testing software quality" },
            answer: "D"
          },
          {
            number: 30,
            question: "Which of the following is the foundation from which software quality is measured?",
            options: { A: "Hardware", B: "Design", C: "Programmer", D: "Software application" },
            answer: "D"
          }
        ]
      }
    ],
    // Map of userId -> { [reviewerId]: unlockedAtISOString }
    unlockedAccess: {},
    // Map of userId -> { [reviewerId]: { score, total, pct, updatedAt } }
    scores: {}
  };
}

module.exports = { createSeedData };
